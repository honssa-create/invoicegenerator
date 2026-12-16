import type { ClickUpComment, ClickUpTask } from './clickup';
import { fetchClickUpListTaskPage, fetchClickUpTaskComments } from './clickup';
import db from './db';
import { getSyncState, setSyncState } from './hub-server';
import { getClickUpCredentials } from './integration-settings-server';
import {
  CLICKUP_PAYMENT_WEBHOOK_PATH,
  clickUpPaymentListId,
  clickUpPaymentWebhookUrl,
  DEFAULT_PAYMENT_LEDGER_CATEGORY,
  extractPaymentLedgerRows,
  isClickUpAttachmentUrl,
  isPaymentLedgerCategory,
  isPaymentLedgerMethod,
  paymentMethodFromText,
  ORDER_12194_SAME_DAY_REPAIR,
  ORDER_12212_SAME_DAY_REPAIR,
  planOrder12194SameDayRepair,
  planOrder12212SameDayRepair,
  SAME_DAY_UNCERTAIN_NOTE,
  type PaymentLedgerAttachment,
  type PaymentLedgerCategory,
  type PaymentLedgerDraft,
} from './payment-ledger';

/** One-shot key. Set after order 12212 uncertain same-day rows have been folded once. */
export const ORDER_12212_SAME_DAY_FOLD_MIGRATION = 'payment_ledger_order_12212_same_day_fold_v1';

/**
 * One-shot key for order 12194.
 * Written only after a merge, or when no uncertain 12194 comment rows remain.
 * An empty pass that still sees the uncertain pair does not record the key
 * (order 12212 v1 recorded the key even when the pair was still stored).
 */
export const ORDER_12194_SAME_DAY_FOLD_MIGRATION = 'payment_ledger_order_12194_same_day_fold_v1';

const PROVIDER = 'clickup';
const COMMENT_BUDGET = 40;
const COMMENT_STALE_MS = 24 * 60 * 60 * 1000;
const MAX_LIST_PAGES_PER_WALK = 20;
const KEY = {
  scanPage: 'payment_ledger_scan_page',
  scanOffset: 'payment_ledger_scan_offset',
  watermark: 'payment_ledger_watermark',
  incSince: 'payment_ledger_inc_since',
  incNext: 'payment_ledger_inc_next',
  incPage: 'payment_ledger_inc_page',
  incOffset: 'payment_ledger_inc_offset',
  last: 'payment_ledger_last',
} as const;

export type PaymentLedgerEntry = {
  id: number;
  paid_date: string | null;
  amount: number | null;
  order_no: string | null;
  notes: string | null;
  link: string | null;
  attachments: PaymentLedgerAttachment[];
  source: string;
  clickup_task_id: string | null;
  category: PaymentLedgerCategory;
  payment_method: string | null;
  updated_at: string | null;
};

export type PaymentLedgerSyncResult = {
  user_id: number;
  list_id: string;
  tasks_seen: number;
  comment_fetches: number;
  upserted: number;
  removed: number;
  cycle_complete: boolean;
  errors: string[];
  skipped?: string;
  /** Set on the sync that runs the order 12212 one-shot, including when nothing needed folding. */
  order_12212_folded?: number;
  /**
   * Set on the sync that records the order 12194 one-shot.
   * Omitted when the uncertain pair is still stored and nothing was merged, so the next sync retries.
   */
  order_12194_folded?: number;
};

export type PaymentLedgerClickUpClient = {
  listPage: (
    page: number,
    opts?: { date_updated_gt?: string },
  ) => Promise<{ tasks: ClickUpTask[]; hasMore: boolean }>;
  comments: (taskId: string) => Promise<ClickUpComment[]>;
};

type TaskCursor = { date_updated: string | null; comments_checked_at: string | null };

function numState(value: string | null): number {
  const n = Number(value || '0');
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function emptyResult(userId: number, listId: string): PaymentLedgerSyncResult {
  return {
    user_id: userId,
    list_id: listId,
    tasks_seen: 0,
    comment_fetches: 0,
    upserted: 0,
    removed: 0,
    cycle_complete: false,
    errors: [],
  };
}

function pushError(result: PaymentLedgerSyncResult, message: string) {
  if (result.errors.length >= 15) return;
  result.errors.push(message);
}

async function readState(userId: number, key: string): Promise<string | null> {
  return getSyncState(userId, PROVIDER, key);
}

async function writeState(userId: number, key: string, value: string): Promise<void> {
  await setSyncState(userId, PROVIDER, key, value);
}

async function clearState(userId: number, key: string): Promise<void> {
  await db
    .prepare(`DELETE FROM integration_sync_state WHERE user_id = ? AND provider = ? AND store_key = ?`)
    .run(userId, PROVIDER, key);
}

function parseAttachments(raw: unknown): PaymentLedgerAttachment[] {
  if (Array.isArray(raw)) return raw as PaymentLedgerAttachment[];
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as PaymentLedgerAttachment[]) : [];
  } catch {
    return [];
  }
}

export async function listPaymentLedger(userId: number): Promise<PaymentLedgerEntry[]> {
  const rows = await db
    .prepare(
      `SELECT id, paid_date, amount, order_no, notes, link, attachments_json, source, clickup_task_id,
              category, payment_method, updated_at
       FROM payment_ledger
       WHERE user_id = ?
       ORDER BY paid_date DESC NULLS LAST, id DESC
       LIMIT 2000`,
    )
    .all(userId);
  return rows.map((row) => ({
    id: Number(row.id),
    paid_date: (row.paid_date as string) || null,
    amount: row.amount == null ? null : Number(row.amount),
    order_no: (row.order_no as string) || null,
    notes: (row.notes as string) || null,
    link: (row.link as string) || null,
    attachments: parseAttachments(row.attachments_json),
    source: String(row.source || ''),
    clickup_task_id: (row.clickup_task_id as string) || null,
    category: isPaymentLedgerCategory(row.category) ? row.category : DEFAULT_PAYMENT_LEDGER_CATEGORY,
    payment_method: typeof row.payment_method === 'string' && row.payment_method.trim() ? row.payment_method.trim() : null,
    updated_at: (row.updated_at as string) || null,
  }));
}

/** Manual 類別 edit. Sync inserts default 回禮 and does not overwrite this on later polls. */
export async function updatePaymentLedgerCategory(
  userId: number,
  entryId: number,
  category: string,
): Promise<PaymentLedgerEntry | null> {
  if (!isPaymentLedgerCategory(category)) return null;
  const updated = await db
    .prepare(
      `UPDATE payment_ledger
       SET category = ?, updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
       WHERE id = ? AND user_id = ?`,
    )
    .run(category, entryId, userId);
  if (!updated.changes) return null;
  const rows = await listPaymentLedger(userId);
  return rows.find((row) => row.id === entryId) || null;
}

/** Manual 付款方式 edit. Empty string clears the cell and is kept across later syncs. */
export async function updatePaymentLedgerMethod(
  userId: number,
  entryId: number,
  paymentMethod: string,
): Promise<PaymentLedgerEntry | null> {
  const updated = await db
    .prepare(
      `UPDATE payment_ledger
       SET payment_method = ?, updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
       WHERE id = ? AND user_id = ?`,
    )
    .run(paymentMethod.trim() || '', entryId, userId);
  if (!updated.changes) return null;
  const rows = await listPaymentLedger(userId);
  return rows.find((row) => row.id === entryId) || null;
}

/**
 * Fill blank 付款方式 from notes already stored on the row.
 * Runs at the start of each sync, including rows whose ClickUp task is not refetched this pass.
 * A manual value (including a cleared empty string) is left as-is.
 */
export async function backfillPaymentMethodsFromNotes(userId: number): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT id, notes
       FROM payment_ledger
       WHERE user_id = ? AND payment_method IS NULL AND notes IS NOT NULL AND btrim(notes) <> ''`,
    )
    .all(userId);
  let filled = 0;
  for (const row of rows) {
    const method = paymentMethodFromText(String(row.notes || ''));
    if (!method) continue;
    const result = await db
      .prepare(
        `UPDATE payment_ledger
         SET payment_method = ?, updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
         WHERE id = ? AND user_id = ? AND payment_method IS NULL`,
      )
      .run(method, row.id, userId);
    filled += result.changes || 0;
  }
  return filled;
}

export async function paymentLedgerSyncStatus(
  userId: number,
  origin?: string,
): Promise<{
  configured: boolean;
  list_id: string;
  scan_page: number;
  watermark: string | null;
  last: PaymentLedgerSyncResult | null;
  webhook_secret_set: boolean;
  webhook_path: string;
  webhook_url: string;
}> {
  const creds = await getClickUpCredentials(userId);
  const lastRaw = await readState(userId, KEY.last);
  let last: PaymentLedgerSyncResult | null = null;
  if (lastRaw) {
    try {
      last = JSON.parse(lastRaw) as PaymentLedgerSyncResult;
    } catch {
      last = null;
    }
  }
  return {
    configured: Boolean(creds.api_token.trim()),
    list_id: clickUpPaymentListId(),
    scan_page: numState(await readState(userId, KEY.scanPage)),
    watermark: await readState(userId, KEY.watermark),
    last,
    webhook_secret_set: Boolean(process.env.CLICKUP_WEBHOOK_SECRET?.trim()),
    webhook_path: CLICKUP_PAYMENT_WEBHOOK_PATH,
    webhook_url: origin ? clickUpPaymentWebhookUrl(origin) : '',
  };
}

async function taskCursor(userId: number, taskId: string): Promise<TaskCursor | null> {
  const row = await db
    .prepare(
      `SELECT date_updated, comments_checked_at FROM payment_ledger_tasks WHERE user_id = ? AND task_id = ?`,
    )
    .get(userId, taskId) as TaskCursor | undefined;
  return row || null;
}

function needsCommentFetch(prev: TaskCursor | null, task: ClickUpTask, now: number): boolean {
  if (!prev?.comments_checked_at) return true;
  if ((prev.date_updated || '') !== (task.date_updated || '')) return true;
  const checked = Date.parse(prev.comments_checked_at);
  if (!Number.isFinite(checked)) return true;
  return now - checked > COMMENT_STALE_MS;
}

async function deleteSourceExcept(
  userId: number,
  taskId: string,
  source: PaymentLedgerDraft['source'],
  keys: string[],
): Promise<number> {
  if (!keys.length) {
    const result = await db
      .prepare(`DELETE FROM payment_ledger WHERE user_id = ? AND clickup_task_id = ? AND source = ?`)
      .run(userId, taskId, source);
    return result.changes;
  }
  const placeholders = keys.map(() => '?').join(', ');
  const result = await db
    .prepare(
      `DELETE FROM payment_ledger
       WHERE user_id = ? AND clickup_task_id = ? AND source = ? AND dedupe_key NOT IN (${placeholders})`,
    )
    .run(userId, taskId, source, ...keys);
  return result.changes;
}

const LEDGER_UPSERT_BATCH = 40;

async function upsertRows(userId: number, rows: PaymentLedgerDraft[]): Promise<void> {
  for (let i = 0; i < rows.length; i += LEDGER_UPSERT_BATCH) {
    const chunk = rows.slice(i, i + LEDGER_UPSERT_BATCH);
    const tuples: string[] = [];
    const params: unknown[] = [];
    for (const row of chunk) {
      tuples.push(
        `(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'))`,
      );
      params.push(
        userId,
        row.dedupe_key,
        row.paid_date,
        row.amount,
        row.order_no || null,
        row.notes || null,
        row.link || null,
        JSON.stringify(row.attachments || []),
        row.clickup_task_id,
        row.source,
        row.category || DEFAULT_PAYMENT_LEDGER_CATEGORY,
        row.payment_method || null,
      );
    }
    await db
      .prepare(
        `INSERT INTO payment_ledger (
           user_id, dedupe_key, paid_date, amount, order_no, notes, link, attachments_json,
           clickup_task_id, source, category, payment_method, updated_at
         ) VALUES ${tuples.join(', ')}
         ON CONFLICT (user_id, dedupe_key) DO UPDATE SET
           paid_date = EXCLUDED.paid_date,
           amount = EXCLUDED.amount,
           order_no = EXCLUDED.order_no,
           notes = EXCLUDED.notes,
           link = EXCLUDED.link,
           attachments_json = EXCLUDED.attachments_json,
           clickup_task_id = EXCLUDED.clickup_task_id,
           source = EXCLUDED.source,
           payment_method = COALESCE(payment_ledger.payment_method, EXCLUDED.payment_method),
           updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')`,
      )
      .run(...params);
  }
}

type StoredLedgerRow = {
  user_id: number | string;
  dedupe_key: string;
  paid_date: string | null;
  amount: number | string | null;
  order_no: string | null;
  notes: string | null;
  link: string | null;
  attachments_json: unknown;
  clickup_task_id: string | null;
  source: string | null;
  category: string | null;
  payment_method: string | null;
};

function finiteAmount(value: number | string | null): number | null {
  if (value == null || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function repairStoredSameDayFold(
  orderNo: string,
  planRows: (rows: PaymentLedgerDraft[]) => { updates: PaymentLedgerDraft[]; delete_keys: string[] },
): Promise<number> {
  const rows = await db
    .prepare(
      `SELECT user_id, dedupe_key, paid_date, amount, order_no, notes, link, attachments_json,
              clickup_task_id, source, category, payment_method
       FROM payment_ledger
       WHERE btrim(order_no) = ?`,
    )
    .all<StoredLedgerRow>(orderNo);

  const groups = new Map<string, { userId: number; drafts: PaymentLedgerDraft[] }>();
  for (const row of rows) {
    if (row.source !== 'comment' && row.source !== 'installment') continue;
    const userId = Number(row.user_id);
    const taskId = row.clickup_task_id || '';
    const key = `${userId}\0${taskId}`;
    const group = groups.get(key) || { userId, drafts: [] };
    group.drafts.push({
      dedupe_key: row.dedupe_key,
      paid_date: row.paid_date,
      amount: finiteAmount(row.amount),
      order_no: (row.order_no || '').trim(),
      notes: row.notes || '',
      link: row.link || '',
      attachments: parseAttachments(row.attachments_json),
      clickup_task_id: taskId,
      source: row.source,
      category: isPaymentLedgerCategory(row.category) ? row.category : DEFAULT_PAYMENT_LEDGER_CATEGORY,
      payment_method: isPaymentLedgerMethod(row.payment_method) ? row.payment_method : null,
    });
    groups.set(key, group);
  }

  let merged = 0;
  await db.transaction(async () => {
    for (const group of Array.from(groups.values())) {
      const plan = planRows(group.drafts);
      for (const update of plan.updates) {
        await db
          .prepare(
            `UPDATE payment_ledger
             SET notes = ?, attachments_json = ?, amount = ?,
                 payment_method = COALESCE(payment_ledger.payment_method, ?),
                 updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
             WHERE user_id = ? AND dedupe_key = ? AND source = 'installment'`,
          )
          .run(
            update.notes || null,
            JSON.stringify(update.attachments || []),
            update.amount,
            update.payment_method || null,
            group.userId,
            update.dedupe_key,
          );
      }
      for (const dedupeKey of plan.delete_keys) {
        const result = await db
          .prepare(
            `DELETE FROM payment_ledger
             WHERE user_id = ? AND dedupe_key = ? AND source = 'comment' AND btrim(order_no) = ?`,
          )
          .run(group.userId, dedupeKey, orderNo);
        merged += result.changes || 0;
      }
    }
  });
  return merged;
}

/**
 * Merge already-stored order 12212 same-day duplicates that the corrected rule calls one payment.
 * Does not delete uncertain rows for any other order, and does not touch a 12212 comment the rule still calls two or uncertain.
 */
export async function repairOrder12212SameDayFold(): Promise<number> {
  return repairStoredSameDayFold(ORDER_12212_SAME_DAY_REPAIR, planOrder12212SameDayRepair);
}

/**
 * Merge already-stored order 12194 partial-payment duplicates that the corrected rule calls one payment.
 * Does not delete uncertain rows for any other order, and does not touch a 12194 comment the rule still calls two or uncertain.
 */
export async function repairOrder12194SameDayFold(): Promise<number> {
  return repairStoredSameDayFold(ORDER_12194_SAME_DAY_REPAIR, planOrder12194SameDayRepair);
}

async function uncertainCommentCount(orderNo: string): Promise<number> {
  const row = (await db
    .prepare(
      `SELECT COUNT(*)::int AS n
       FROM payment_ledger
       WHERE btrim(order_no) = ?
         AND source = 'comment'
         AND COALESCE(notes, '') LIKE ?`,
    )
    .get(orderNo, `%${SAME_DAY_UNCERTAIN_NOTE}%`)) as { n: number | string } | undefined;
  return Number(row?.n || 0);
}

/** Runs the order 12212 fold once per database. Later syncs leave every ledger row alone. */
export async function repairOrder12212SameDayFoldOnce(): Promise<{ merged: number; applied: boolean }> {
  const done = await db
    .prepare(`SELECT key FROM app_migrations WHERE key = ?`)
    .get(ORDER_12212_SAME_DAY_FOLD_MIGRATION);
  if (done) return { merged: 0, applied: false };
  const merged = await repairOrder12212SameDayFold();
  await db
    .prepare(`INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING`)
    .run(ORDER_12212_SAME_DAY_FOLD_MIGRATION);
  return { merged, applied: true };
}

/**
 * Runs the order 12194 fold until it merges a row or no uncertain 12194 comment remains.
 * Does not record the migration on an empty pass while that uncertain pair is still stored.
 */
export async function repairOrder12194SameDayFoldOnce(): Promise<{ merged: number; applied: boolean }> {
  const done = await db
    .prepare(`SELECT key FROM app_migrations WHERE key = ?`)
    .get(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
  if (done) return { merged: 0, applied: false };
  const merged = await repairOrder12194SameDayFold();
  const remaining = await uncertainCommentCount(ORDER_12194_SAME_DAY_REPAIR);
  if (merged <= 0 && remaining > 0) return { merged: 0, applied: false };
  await db
    .prepare(`INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING`)
    .run(ORDER_12194_SAME_DAY_FOLD_MIGRATION);
  return { merged, applied: true };
}

/** Replace installment rows for a task. Comment rows are replaced only when comments were fetched. */
export async function saveTaskPaymentRows(
  userId: number,
  taskId: string,
  rows: PaymentLedgerDraft[],
  opts: { replaceComments: boolean },
): Promise<{ upserted: number; removed: number }> {
  const installments = rows.filter((row) => row.source === 'installment');
  const comments = rows.filter((row) => row.source === 'comment');
  let removed = 0;
  let upserted = 0;
  await db.transaction(async () => {
    removed += await deleteSourceExcept(
      userId,
      taskId,
      'installment',
      installments.map((row) => row.dedupe_key),
    );
    if (opts.replaceComments) {
      removed += await deleteSourceExcept(
        userId,
        taskId,
        'comment',
        comments.map((row) => row.dedupe_key),
      );
    }
    const toWrite = opts.replaceComments ? rows : installments;
    if (toWrite.length > 0) {
      await upsertRows(userId, toWrite);
      upserted += toWrite.length;
    }
  });
  return { upserted, removed };
}

/** Full refresh of one task: payment fields and every payment comment. Used by the ClickUp webhook. */
export async function applyPaymentLedgerTask(
  userId: number,
  task: ClickUpTask,
  comments: ClickUpComment[],
): Promise<{ upserted: number; removed: number }> {
  const rows = extractPaymentLedgerRows(task, comments);
  const saved = await saveTaskPaymentRows(userId, task.id, rows, { replaceComments: true });
  await rememberTask(userId, task, new Date().toISOString());
  return saved;
}

async function rememberTask(
  userId: number,
  task: ClickUpTask,
  commentsCheckedAt: string | null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO payment_ledger_tasks (user_id, task_id, date_updated, comments_checked_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, task_id) DO UPDATE SET
         date_updated = EXCLUDED.date_updated,
         comments_checked_at = COALESCE(EXCLUDED.comments_checked_at, payment_ledger_tasks.comments_checked_at)`,
    )
    .run(userId, task.id, task.date_updated || null, commentsCheckedAt);
}

type WalkArgs = {
  userId: number;
  client: PaymentLedgerClickUpClient;
  result: PaymentLedgerSyncResult;
  since: string | null;
  page: number;
  offset: number;
  budget: number;
  seen: Set<string>;
  now: number;
};

async function walkTasks(
  args: WalkArgs,
): Promise<{ budget: number; page: number; offset: number; finished: boolean; blocked: boolean }> {
  let { page, offset, budget } = args;
  let pageFetches = 0;
  while (budget > 0 && pageFetches < MAX_LIST_PAGES_PER_WALK) {
    pageFetches += 1;
    const dateUpdatedGt = args.since ? String(Math.max(0, Number(args.since) - 60_000)) : undefined;
    const { tasks } = await args.client.listPage(page, dateUpdatedGt ? { date_updated_gt: dateUpdatedGt } : undefined);
    if (!tasks.length) return { budget, page: 0, offset: 0, finished: true, blocked: false };
    const slice = tasks.slice(offset);
    let index = 0;
    for (const task of slice) {
      if (!task?.id) {
        index += 1;
        continue;
      }
      if (args.seen.has(task.id)) {
        index += 1;
        args.result.tasks_seen += 1;
        continue;
      }
      const prev = await taskCursor(args.userId, task.id);
      const fetchComments = needsCommentFetch(prev, task, args.now);
      if (fetchComments && budget <= 0) break;
      args.seen.add(task.id);
      args.result.tasks_seen += 1;
      let comments: ClickUpComment[] | null = null;
      let replaceComments = false;
      if (fetchComments) {
        budget -= 1;
        args.result.comment_fetches += 1;
        try {
          comments = await args.client.comments(task.id);
          replaceComments = true;
        } catch (err) {
          pushError(
            args.result,
            `Task ${task.id}: ${err instanceof Error ? err.message : 'comment fetch failed'}`,
          );
          // Leave the page cursor on this task and do not mark comments checked.
          return { budget, page, offset: offset + index, finished: false, blocked: true };
        }
      } else {
        index += 1;
        continue;
      }
      const rows = extractPaymentLedgerRows(task, comments || []);
      try {
        const saved = await saveTaskPaymentRows(args.userId, task.id, rows, { replaceComments });
        args.result.upserted += saved.upserted;
        args.result.removed += saved.removed;
      } catch (err) {
        pushError(
          args.result,
          `Task ${task.id}: ${err instanceof Error ? err.message : 'save failed'}`,
        );
        return { budget, page, offset: offset + index, finished: false, blocked: true };
      }
      await rememberTask(args.userId, task, new Date(args.now).toISOString());
      index += 1;
    }
    offset += index;
    if (offset < tasks.length) return { budget, page, offset, finished: false, blocked: false };
    if (tasks.length < 100) return { budget, page: 0, offset: 0, finished: true, blocked: false };
    page += 1;
    offset = 0;
  }
  return { budget, page, offset, finished: false, blocked: false };
}

function defaultClient(token: string, listId: string): PaymentLedgerClickUpClient {
  return {
    listPage: (page, opts) =>
      fetchClickUpListTaskPage({ api_token: token, list_id: listId }, page, {
        include_closed: true,
        date_updated_gt: opts?.date_updated_gt,
      }),
    comments: (taskId) => fetchClickUpTaskComments(token, taskId),
  };
}

/**
 * Poll Nestiee 婚宴回禮 for payment comments and payment fields.
 * Each call fetches at most {@link COMMENT_BUDGET} comment threads so cron stays inside ClickUp rate limits.
 * Order Hub sync does not read comments; this job owns that.
 */
export async function syncPaymentLedger(
  userId: number,
  client?: PaymentLedgerClickUpClient,
): Promise<PaymentLedgerSyncResult> {
  const listId = clickUpPaymentListId();
  const result = emptyResult(userId, listId);
  try {
    const repair = await repairOrder12212SameDayFoldOnce();
    if (repair.applied) result.order_12212_folded = repair.merged;
  } catch (err) {
    pushError(
      result,
      `Order 12212 same-day fold: ${err instanceof Error ? err.message : 'repair failed'}`,
    );
  }
  try {
    const repair = await repairOrder12194SameDayFoldOnce();
    if (repair.applied) result.order_12194_folded = repair.merged;
  } catch (err) {
    pushError(
      result,
      `Order 12194 same-day fold: ${err instanceof Error ? err.message : 'repair failed'}`,
    );
  }
  try {
    await backfillPaymentMethodsFromNotes(userId);
  } catch (err) {
    pushError(
      result,
      `付款方式 backfill: ${err instanceof Error ? err.message : 'backfill failed'}`,
    );
  }
  const creds = await getClickUpCredentials(userId);
  const token = creds.api_token.trim();
  if (!token && !client) {
    result.skipped =
      'ClickUp API token is not set. Add it under Settings → Integrations → ClickUp, or set CLICKUP_API_TOKEN.';
    result.errors.push(result.skipped);
    await writeState(userId, KEY.last, JSON.stringify(result));
    return result;
  }
  const api = client || defaultClient(token, listId);
  const now = Date.now();
  const seen = new Set<string>();
  let budget = COMMENT_BUDGET;

  try {
    let incSince = await readState(userId, KEY.incSince);
    let incNext = await readState(userId, KEY.incNext);
    let incPage = numState(await readState(userId, KEY.incPage));
    let incOffset = numState(await readState(userId, KEY.incOffset));
    const watermark = await readState(userId, KEY.watermark);
    if (!incSince && watermark) {
      incSince = watermark;
      incNext = String(now);
      incPage = 0;
      incOffset = 0;
    }

    let incrementalOpen = Boolean(incSince);
    if (incSince) {
      const walked = await walkTasks({
        userId,
        client: api,
        result,
        since: incSince,
        page: incPage,
        offset: incOffset,
        budget,
        seen,
        now,
      });
      budget = walked.budget;
      if (walked.finished && !walked.blocked) {
        await writeState(userId, KEY.watermark, incNext || String(now));
        await clearState(userId, KEY.incSince);
        await clearState(userId, KEY.incNext);
        await clearState(userId, KEY.incPage);
        await clearState(userId, KEY.incOffset);
        incrementalOpen = false;
      } else {
        await writeState(userId, KEY.incSince, incSince);
        await writeState(userId, KEY.incNext, incNext || String(now));
        await writeState(userId, KEY.incPage, String(walked.page));
        await writeState(userId, KEY.incOffset, String(walked.offset));
        if (walked.blocked) incrementalOpen = true;
      }
    }

    if (!incrementalOpen && budget > 0) {
      const scanPage = numState(await readState(userId, KEY.scanPage));
      const scanOffset = numState(await readState(userId, KEY.scanOffset));
      const walked = await walkTasks({
        userId,
        client: api,
        result,
        since: null,
        page: scanPage,
        offset: scanOffset,
        budget,
        seen,
        now,
      });
      if (walked.finished && !walked.blocked) {
        await writeState(userId, KEY.scanPage, '0');
        await writeState(userId, KEY.scanOffset, '0');
        result.cycle_complete = true;
        if (!(await readState(userId, KEY.watermark))) {
          await writeState(userId, KEY.watermark, String(now));
        }
      } else {
        await writeState(userId, KEY.scanPage, String(walked.page));
        await writeState(userId, KEY.scanOffset, String(walked.offset));
        // A failed comment fetch or save must not start the incremental watermark past that task.
        if (!walked.blocked && !(await readState(userId, KEY.watermark))) {
          await writeState(userId, KEY.watermark, String(now));
        }
      }
    }
  } catch (err) {
    pushError(result, err instanceof Error ? err.message : 'Payment ledger sync failed');
  }

  await writeState(userId, KEY.last, JSON.stringify(result));
  return result;
}

const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;

export type LedgerFileResult =
  | { body: Uint8Array; contentType: string }
  | { error: string; status: number };

function contentTypeFor(header: string | null, name: string): string {
  const raw = (header || '').split(';')[0].trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream') return raw;
  const ext = (name.split('?')[0].match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'png') return 'image/png';
  if (ext === 'gif') return 'image/gif';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'pdf') return 'application/pdf';
  return raw || 'application/octet-stream';
}

/** Follow only ClickUp hosts. Try the public URL first, then the API token if ClickUp refuses it. */
async function fetchClickUpFile(startUrl: string, token: string): Promise<Response> {
  let current = startUrl;
  let usedToken = false;
  for (let hop = 0; hop < 4; hop += 1) {
    const parsed = new URL(current);
    if (parsed.protocol !== 'https:' || !isClickUpAttachmentUrl(current)) {
      throw new Error('Attachment URL is not on a ClickUp host.');
    }
    const headers: Record<string, string> = {};
    if (token && usedToken) headers.Authorization = token;
    const res = await fetch(current, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) return res;
      current = new URL(location, current).toString();
      continue;
    }
    if ((res.status === 401 || res.status === 403) && token && !usedToken) {
      usedToken = true;
      continue;
    }
    return res;
  }
  throw new Error('Attachment redirect loop.');
}

export async function readLedgerAttachment(
  userId: number,
  entryId: number,
  index: number,
  variant: 'thumb' | 'full',
): Promise<LedgerFileResult> {
  const row = await db
    .prepare(`SELECT attachments_json FROM payment_ledger WHERE id = ? AND user_id = ?`)
    .get(entryId, userId) as { attachments_json?: string } | undefined;
  if (!row) return { error: 'Not found', status: 404 };
  const attachments = parseAttachments(row.attachments_json);
  const item = attachments[index];
  if (!item) return { error: 'Not found', status: 404 };
  const url = (variant === 'thumb' ? item.thumbnail_url || item.url : item.url || '').trim();
  if (!url || !isClickUpAttachmentUrl(url)) return { error: 'Not a ClickUp file', status: 400 };

  const token = (await getClickUpCredentials(userId)).api_token.trim();
  let res: Response;
  try {
    res = await fetchClickUpFile(url, token);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Attachment fetch failed';
    return { error: message, status: 502 };
  }
  if (!res.ok) return { error: `ClickUp file ${res.status}`, status: 502 };
  const contentType = contentTypeFor(res.headers.get('content-type'), item.name || url);
  if (contentType.startsWith('text/html')) return { error: 'Attachment was not a file', status: 502 };
  const buffer = new Uint8Array(await res.arrayBuffer());
  if (buffer.byteLength > MAX_ATTACHMENT_BYTES) return { error: 'Attachment is too large', status: 413 };
  return { body: buffer, contentType };
}
