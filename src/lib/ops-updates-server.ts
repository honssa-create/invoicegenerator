import db from './db';
import { backfillCindyGiftUpdatesOnce } from './ops-gift-cindy-backfill';
import { clickupConfigured } from './integration-settings-server';
import { getWooStoreConfigs } from './woocommerce';
import { addCalendarDays } from './wedding-gift-confirmation';
import {
  OPS_GIFT_NEW_WINDOW_DAYS,
  buildOpsPageModel,
  buildWeddingGiftUpdateEvents,
  clickUpTaskUrl,
  deliveryWindowForShipMonth,
  eventClockTime,
  formatRescheduleLine,
  hkClock,
  nestieeWaybill,
  normalizeIsoDate,
  parseOpsMonth,
  resolveTargetShipDate,
  wooOrderAdminUrl,
  type OpsPageModel,
  type OpsSourceOrder,
  type OpsStoredEvent,
} from './ops-updates';

interface OrderRow {
  id: number;
  source_platform: string;
  original_order_id: string | null;
  po_number: string | null;
  name: string | null;
  status: string | null;
  notes: string | null;
  due_date: string | null;
  fields_json: string | null;
  created_at: string | null;
}

function parseFields(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export async function recordClickUpOpsUpdate(
  userId: number,
  input: {
    inserted: boolean;
    orderId: number;
    orderNumber: string;
    customerName: string;
    previousAddress: string;
    nextAddress: string;
    previousFields: Record<string, unknown>;
    nextFields: Record<string, unknown>;
    taskId: string;
    taskUrl: string;
  },
): Promise<void> {
  const drafts = buildWeddingGiftUpdateEvents({
    inserted: input.inserted,
    previousAddress: input.previousAddress,
    nextAddress: input.nextAddress,
    previousFields: input.previousFields,
    nextFields: input.nextFields,
  });
  if (!drafts.length) return;
  const eventDate = hkClock().ymd;
  const sourceUrl = clickUpTaskUrl(input.taskId, input.taskUrl);
  const insert = db.prepare(
    `INSERT INTO ops_update_events (
       user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key
     ) VALUES (?, ?, 'gift', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
  );
  for (const draft of drafts) {
    await insert.run(
      userId,
      input.orderId,
      draft.tag,
      input.orderNumber,
      input.customerName,
      eventDate,
      draft.headline,
      sourceUrl,
      `${input.orderId}:${draft.dedupeTag || draft.tag}:${draft.signature}`,
    );
  }
}

async function loadOrderShipDates(userId: number, orderIds: number[]): Promise<Record<number, string>> {
  const unique = Array.from(new Set(orderIds.filter((id) => Number.isInteger(id) && id > 0)));
  if (!unique.length) return {};
  const marks = unique.map(() => '?').join(', ');
  const rows = (await db
    .prepare(`SELECT id, due_date, fields_json FROM orders WHERE user_id = ? AND id IN (${marks})`)
    .all(userId, ...unique)) as { id: number; due_date: string | null; fields_json: string | null }[];
  const out: Record<number, string> = {};
  for (const row of rows) {
    out[row.id] = resolveTargetShipDate(parseFields(row.fields_json), row.due_date).targetShipDate;
  }
  return out;
}

function toSourceOrder(row: OrderRow, storeUrl: string): OpsSourceOrder {
  const fields = parseFields(row.fields_json);
  const dates = resolveTargetShipDate(fields, row.due_date);
  const externalId = String(row.original_order_id || '').trim();
  const orderNumber = String(row.po_number || '').trim() || externalId || String(row.id);
  const woo = row.source_platform === 'nestiee';
  return {
    id: row.id,
    orderNumber,
    externalId,
    name: String(row.name || '').trim() || '—',
    status: String(row.status || '').trim(),
    notes: String(row.notes || '').trim(),
    deliveryDate: dates.deliveryDate,
    targetShipDate: dates.targetShipDate,
    targetOverridden: dates.overridden,
    waybill: woo ? nestieeWaybill(fields) : '',
    createdDate: String(row.created_at || '').slice(0, 10),
    sourceUrl: woo ? wooOrderAdminUrl(storeUrl, externalId) : clickUpTaskUrl(externalId),
    waybillSynced: woo && Object.prototype.hasOwnProperty.call(fields, 'woo_waybill'),
  };
}

export async function loadOpsPage(userId: number, monthRaw: string | null): Promise<OpsPageModel> {
  // Same one-shot as boot. A skipped schema boot still fills the feed on the next read.
  await backfillCindyGiftUpdatesOnce();
  const clock = hkClock();
  const month = parseOpsMonth(monthRaw, clock.ymd);
  const window = deliveryWindowForShipMonth(month.year, month.month);
  const giftSince = addCalendarDays(clock.ymd, -OPS_GIFT_NEW_WINDOW_DAYS);

  const [stores, clickupOn, syncRows, orderRows, eventRows] = await Promise.all([
    getWooStoreConfigs(userId),
    clickupConfigured(userId),
    db
      .prepare(
        `SELECT provider, store_key, last_synced_at
         FROM integration_sync_state
         WHERE user_id = ?
           AND ((provider = 'woocommerce' AND store_key = 'nestiee')
             OR (provider = 'clickup' AND store_key = 'tasks'))`,
      )
      .all(userId) as Promise<{ provider: string; store_key: string; last_synced_at: string | null }[]>,
    db
      .prepare(
        `SELECT id, source_platform, original_order_id, po_number, name, status, notes,
                due_date, fields_json, created_at
         FROM orders
         WHERE user_id = ?
           AND (
             (source_platform = 'nestiee' AND (
               COALESCE(status, '') NOT IN ('shipped', 'completed')
               OR (due_date >= ? AND due_date <= ?)
             ))
             OR (source_platform = 'clickup' AND created_at >= ?)
           )`,
      )
      .all(userId, window.from, window.to, giftSince) as Promise<OrderRow[]>,
    db
      .prepare(
        `SELECT id, order_id, tag, order_number, customer_name, event_date, headline, source_url, created_at
         FROM ops_update_events
         WHERE user_id = ? AND source = 'gift'
         ORDER BY id DESC
         LIMIT 200`,
      )
      .all(userId) as Promise<
      {
        id: number;
        order_id: number | null;
        tag: string;
        order_number: string | null;
        customer_name: string | null;
        event_date: string | null;
        headline: string;
        source_url: string | null;
        created_at: string | null;
      }[]
    >,
  ]);

  const storeUrl = stores.find((store) => store.platform === 'nestiee')?.storeUrl || 'https://nestiee.com.hk';
  const nestieeConfigured = stores.some((store) => store.platform === 'nestiee');
  const nestieeLastSync =
    syncRows.find((row) => row.provider === 'woocommerce' && row.store_key === 'nestiee')?.last_synced_at || null;
  const clickupLastSync =
    syncRows.find((row) => row.provider === 'clickup' && row.store_key === 'tasks')?.last_synced_at || null;

  const wooOrders = orderRows.filter((row) => row.source_platform === 'nestiee').map((row) => toSourceOrder(row, storeUrl));
  const giftRecent = orderRows.filter((row) => row.source_platform === 'clickup').map((row) => toSourceOrder(row, storeUrl));
  const events: OpsStoredEvent[] = eventRows.map((row) => ({
    id: row.id,
    orderId: row.order_id,
    tag: row.tag,
    orderNumber: row.order_number || '',
    customerName: row.customer_name || '',
    eventDate: normalizeIsoDate(row.event_date) || String(row.event_date || '').slice(0, 10),
    eventTime: eventClockTime(row.created_at),
    headline: row.headline,
    sourceUrl: row.source_url || '',
  }));
  const orderShipDates = await loadOrderShipDates(
    userId,
    events.map((event) => event.orderId || 0),
  );

  return buildOpsPageModel({
    wooOrders,
    giftRecent,
    events,
    today: clock.ymd,
    hour: clock.hour,
    month,
    nestieeConfigured,
    clickupConfigured: clickupOn,
    nestieeLastSync,
    clickupLastSync,
    orderShipDates,
  });
}

export async function listRescheduleLog(userId: number): Promise<
  {
    id: number;
    orderNumber: string;
    customerName: string;
    fromDate: string;
    toDate: string;
    createdAt: string;
  }[]
> {
  const rows = (await db
    .prepare(
      `SELECT l.id, l.order_number, l.from_date, l.to_date, l.created_at, o.name AS customer_name
       FROM ops_reschedule_log l
       LEFT JOIN orders o ON o.id = l.order_id AND o.user_id = l.user_id
       WHERE l.user_id = ?
       ORDER BY l.id DESC
       LIMIT 100`,
    )
    .all(userId)) as {
    id: number;
    order_number: string | null;
    from_date: string | null;
    to_date: string | null;
    created_at: string | null;
    customer_name: string | null;
  }[];
  return rows.map((row) => ({
    id: row.id,
    orderNumber: row.order_number || '',
    customerName: row.customer_name || '',
    fromDate: row.from_date || '',
    toDate: row.to_date || '',
    createdAt: row.created_at || '',
  }));
}

export async function rescheduleWooTargetShip(
  userId: number,
  orderId: number,
  targetShipDate: string,
): Promise<{ ok: true; line: string; unchanged: boolean } | { ok: false; error: string; status: number }> {
  const target = normalizeIsoDate(targetShipDate);
  if (!target) return { ok: false, error: 'Enter a target ship date (YYYY-MM-DD).', status: 400 };

  const row = (await db
    .prepare(
      `SELECT id, source_platform, original_order_id, po_number, fields_json, due_date
       FROM orders
       WHERE id = ? AND user_id = ?`,
    )
    .get(orderId, userId)) as
    | {
        id: number;
        source_platform: string;
        original_order_id: string | null;
        po_number: string | null;
        fields_json: string | null;
        due_date: string | null;
      }
    | undefined;
  if (!row) return { ok: false, error: 'Order not found', status: 404 };
  if (row.source_platform !== 'nestiee') {
    return { ok: false, error: 'Only online orders can be rescheduled here.', status: 400 };
  }

  const fields = parseFields(row.fields_json);
  const current = resolveTargetShipDate(fields, row.due_date);
  if (current.targetShipDate === target) return { ok: true, line: '', unchanged: true };

  const derived = resolveTargetShipDate({ ...fields, ops_target_ship_date: '' }, row.due_date);
  if (derived.targetShipDate === target) delete fields.ops_target_ship_date;
  else fields.ops_target_ship_date = target;

  const orderNumber = String(row.po_number || '').trim() || String(row.original_order_id || row.id);
  const fromDate = current.targetShipDate || '未定';
  const line = formatRescheduleLine(orderNumber, fromDate, target);

  await db
    .prepare(`UPDATE orders SET fields_json = ?, updated_at = datetime('now') WHERE id = ? AND user_id = ?`)
    .run(JSON.stringify(fields), orderId, userId);
  await db
    .prepare(
      `INSERT INTO ops_reschedule_log (user_id, order_id, order_number, from_date, to_date, line)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(userId, orderId, orderNumber, fromDate, target, line);

  return { ok: true, line, unchanged: false };
}
