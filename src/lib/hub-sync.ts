import db from './db';
import type { HubSyncResult } from './hub';
import { HUB_PLATFORM_PREFIX } from './hub';
import {
  findOrderForQuickBooksInvoice,
  getSyncState,
  setSyncState,
  upsertHubInvoice,
  upsertHubOrder,
  listHubCronOwnerUserIds,
} from './hub-server';
import { getQuickBooksCredentials, getClickUpCredentials, clickupConfigured } from './integration-settings-server';
import { fetchClickUpListTasks, fetchClickUpTask, clickUpMsToDateYmd, ClickUpApiError, type ClickUpTask } from './clickup';
import { mapClickUpTaskToUpsert } from './clickup-map';
import { ensurePrepFromWeddingOrder } from './kitchen-prep-server';
import {
  fetchWooOrders,
  fetchWooOrderById,
  getWooStoreConfigs,
  isWooDraftOrder,
  mapCupmokaWooStatus,
  mapNestieeWooStatus,
  mapWooStatus,
  wooCustomerName,
  wooCompanyName,
  wooOrderDescription,
  wooBillingAddress,
  wooShippingAddress,
  type WooStoreConfig,
  type WooOrder,
} from './woocommerce';
import type { HubImportDateRange } from './hub-import';
import {
  orderCreatedInRange,
  rollingHubImportDateRange,
  subtractDaysFromIsoTimestamp,
  wooOrderCreatedBounds,
} from './hub-import';
import { normalizeCustomerName } from './customer-name';
import {
  catchupIntervalElapsed,
  catchupSyncStoreKey,
  shouldSkipSettledHubOrderSync,
} from './hub-sync-perf';
import {
  clickUpIncrementalDateUpdatedGt,
  hubRetryStoreKey,
  mergeRetryFirst,
  nextRetryIds,
  parseRetryIds,
  writeHubSyncBatches,
} from './hub-sync-batch';
import type { HubOrderUpsertInput } from './hub-server';
import { isNestieeWeddingWooStatus, nestieeStoredStatus } from './nestiee-woo-status';

/** Re-fetch Woo orders modified within this many days before last sync (overlap). */
export const HUB_WOO_SYNC_MODIFIED_OVERLAP_DAYS = 7;

type WooUpsert = (
  userId: number,
  input: HubOrderUpsertInput,
) => Promise<{ id: number; inserted: boolean; system_order_no: string }>;

/**
 * Nestiee cron always re-fetches orders created in this window (by date_created) and merges
 * with the modified_after pull so brand-new processing orders are not missed when pagination
 * caps the modified query (oldest-first used to drop the newest rows).
 */
export const NESTIEE_WOO_RECENT_CREATED_SYNC_DAYS = 7;

/**
 * Nestiee incremental cron also re-fetches older orders by date_created so orders that were
 * skipped (e.g. unmapped Woo status) but never modified in Woo can still be imported.
 * Runs at most once per {@link nestieeCatchupIntervalHours} (default 24h), not every cron tick.
 */
export const NESTIEE_WOO_CREATED_CATCHUP_DAYS = 90;

function dedupeWooOrdersById(orders: WooOrder[]): WooOrder[] {
  const byId = new Map<number, WooOrder>();
  for (const order of orders) byId.set(order.id, order);
  return Array.from(byId.values());
}

async function loadExistingHubOrderStatuses(
  userId: number,
  platform: WooStoreConfig['platform'],
  wooIds: string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (wooIds.length === 0) return map;
  const chunkSize = 500;
  for (let i = 0; i < wooIds.length; i += chunkSize) {
    const chunk = wooIds.slice(i, i + chunkSize);
    const placeholders = chunk.map(() => '?').join(', ');
    const rows = (await db
      .prepare(
        `SELECT original_order_id, status FROM orders
         WHERE user_id = ? AND source_platform = ? AND original_order_id IN (${placeholders})`
      )
      .all(userId, platform, ...chunk)) as { original_order_id: string; status: string | null }[];
    for (const row of rows) {
      map.set(String(row.original_order_id), String(row.status || '').trim());
    }
  }
  return map;
}

async function fetchWooOrdersForIncrementalSync(
  userId: number,
  store: WooStoreConfig,
  lastSync: string | null,
  fetchOrders: typeof fetchWooOrders = fetchWooOrders,
): Promise<{ orders: WooOrder[]; ranCreatedCatchup: boolean }> {
  if (!lastSync) {
    return { orders: await fetchOrders(store, {}), ranCreatedCatchup: false };
  }

  const modifiedAfter = subtractDaysFromIsoTimestamp(lastSync, HUB_WOO_SYNC_MODIFIED_OVERLAP_DAYS);
  const modifiedOrders = await fetchOrders(store, { modifiedAfter });

  let merged = modifiedOrders;

  if (store.platform === 'nestiee' && NESTIEE_WOO_RECENT_CREATED_SYNC_DAYS > 0) {
    const recentRange = rollingHubImportDateRange(NESTIEE_WOO_RECENT_CREATED_SYNC_DAYS);
    const bounds = wooOrderCreatedBounds(recentRange);
    const recentCreated = await fetchOrders(store, {
      createdAfter: bounds.after,
      createdBefore: bounds.before,
      dateRange: recentRange,
    });
    merged = dedupeWooOrdersById([...merged, ...recentCreated]);
  }

  if (store.platform !== 'nestiee' || NESTIEE_WOO_CREATED_CATCHUP_DAYS <= 0) {
    return { orders: merged, ranCreatedCatchup: false };
  }

  const lastCatchup = await getSyncState(userId, 'woocommerce', catchupSyncStoreKey(store.platform));
  if (!catchupIntervalElapsed(lastCatchup)) {
    return { orders: merged, ranCreatedCatchup: false };
  }

  const catchupRange = rollingHubImportDateRange(NESTIEE_WOO_CREATED_CATCHUP_DAYS);
  const bounds = wooOrderCreatedBounds(catchupRange);
  const createdOrders = await fetchOrders(store, {
    createdAfter: bounds.after,
    createdBefore: bounds.before,
    dateRange: catchupRange,
  });
  return {
    orders: dedupeWooOrdersById([...merged, ...createdOrders]),
    ranCreatedCatchup: true,
  };
}

export type WooSyncDeps = {
  fetchOrders?: typeof fetchWooOrders;
  fetchOrderById?: typeof fetchWooOrderById;
  upsertOrder?: WooUpsert;
};

async function readRetryIds(userId: number, provider: string, storeKey: string): Promise<string[]> {
  return parseRetryIds(await getSyncState(userId, provider, hubRetryStoreKey(storeKey)));
}

async function writeRetryIds(
  userId: number,
  provider: string,
  storeKey: string,
  ids: string[],
): Promise<void> {
  await setSyncState(userId, provider, hubRetryStoreKey(storeKey), JSON.stringify(ids));
}

export async function syncWooStore(
  userId: number,
  store: WooStoreConfig,
  dateRange?: HubImportDateRange,
  deps?: WooSyncDeps,
): Promise<HubSyncResult> {
  const result: HubSyncResult = {
    platform: store.platform,
    fetched: 0,
    inserted: 0,
    updated: 0,
    skipped: 0,
    linked: 0,
    errors: [],
  };

  const lastSync = await getSyncState(userId, 'woocommerce', store.platform);
  const fetchOrders = deps?.fetchOrders ?? fetchWooOrders;
  const fetchOrderById = deps?.fetchOrderById ?? fetchWooOrderById;
  let orders: WooOrder[];
  let ranCreatedCatchup = false;
  try {
    if (dateRange) {
      const bounds = wooOrderCreatedBounds(dateRange);
      orders = await fetchOrders(store, {
        createdAfter: bounds.after,
        createdBefore: bounds.before,
        dateRange,
      });
    } else {
      const fetched = await fetchWooOrdersForIncrementalSync(userId, store, lastSync, fetchOrders);
      orders = fetched.orders;
      ranCreatedCatchup = fetched.ranCreatedCatchup;
    }
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : 'fetch failed');
    return result;
  }

  // A failed source id is loaded by id even when it is outside the modified window.
  if (!dateRange) {
    const priorRetry = await readRetryIds(userId, 'woocommerce', store.platform);
    for (const id of priorRetry) {
      const numeric = Number(id);
      if (!Number.isFinite(numeric) || numeric <= 0) continue;
      try {
        orders.push(await fetchOrderById(store, numeric));
      } catch (err) {
        result.errors.push(
          `Order ${id}: ${err instanceof Error ? err.message : 'fetch failed'}`,
        );
        return result;
      }
    }
    orders = dedupeWooOrdersById(orders);
  }

  return await ingestWooOrders(userId, store.platform, orders, dateRange, {
    ranCreatedCatchup,
    upsertOrder: deps?.upsertOrder,
  });
}

export async function ingestWooOrders(
  userId: number,
  platform: WooStoreConfig['platform'],
  orders: WooOrder[],
  dateRange?: HubImportDateRange,
  opts?: { ranCreatedCatchup?: boolean; upsertOrder?: WooUpsert },
): Promise<HubSyncResult> {
  const result: HubSyncResult = {
    platform,
    fetched: orders.length,
    inserted: 0,
    updated: 0,
    skipped: 0,
    linked: 0,
    errors: [],
  };

  const dateRows = dateRange
    ? orders.filter((o) => orderCreatedInRange(o.date_created, dateRange))
    : orders;
  // Honour/cupmoka skip Woo checkout drafts. Nestiee drops unmapped statuses
  // (cancelled/refunded/draft); on-hold is stored as on-hold; wc-shipped maps in mapNestieeWooStatus.
  // 燕窩回禮 slugs (wedding-confirmed and other wedding* statuses) are kept so the
  // raw slug can be stored on fields.woo_status. They used to be skipped, which left
  // the previous `processing` status in place.
  const rows = dateRows.filter((order) => {
    if (isWooDraftOrder(order.status)) return false;
    if (platform === 'nestiee') {
      return mapNestieeWooStatus(order.status) != null || isNestieeWeddingWooStatus(order.status);
    }
    return true;
  });
  result.fetched = dateRows.length;
  result.skipped += dateRows.length - rows.length;
  const syncedAt = new Date().toISOString();
  const existingStatuses = await loadExistingHubOrderStatuses(
    userId,
    platform,
    rows.map((o) => String(o.id)),
  );
  const upsertOrder = opts?.upsertOrder ?? upsertHubOrder;
  const toWrite: WooOrder[] = [];
  const intentionallySkipped: string[] = [];
  const storedStatus = (order: WooOrder, existing?: string | null) =>
    platform === 'nestiee'
      ? nestieeStoredStatus(order.status, existing, mapNestieeWooStatus(order.status))
      : platform === 'cupmoka'
        ? mapCupmokaWooStatus(order.status)
        : mapWooStatus(order.status);
  for (const order of rows) {
    const status = storedStatus(order, existingStatuses.get(String(order.id)));
    if (!status) {
      result.skipped += 1;
      intentionallySkipped.push(String(order.id));
      continue;
    }
    const existingStatus = existingStatuses.get(String(order.id));
    if (shouldSkipSettledHubOrderSync(platform, existingStatus, status)) {
      result.skipped += 1;
      intentionallySkipped.push(String(order.id));
      continue;
    }
    toWrite.push(order);
  }

  const written = new Map<string, boolean>();
  const outcome = await writeHubSyncBatches({
    items: toWrite,
    idOf: (order) => String(order.id),
    transaction: (fn) => db.transaction(fn),
    write: async (order) => {
      const status = storedStatus(order, existingStatuses.get(String(order.id)));
      if (!status) return;
      const upsert = await upsertOrder(userId, {
        source_platform: platform,
        original_order_id: String(order.id),
        customer_name: wooCustomerName(order),
        total_amount: Number(order.total) || 0,
        status,
        created_at: order.date_created.replace('T', ' ').slice(0, 19),
        customer_email: order.billing?.email || null,
        phone: order.billing?.phone || null,
        shipping_address: wooShippingAddress(order),
        billing_address: wooBillingAddress(order),
        company_name: wooCompanyName(order),
        description: wooOrderDescription(order),
        notes: order.customer_note?.trim() || null,
        external_po_number: order.number,
        raw_payload: order as unknown as Record<string, unknown>,
      });
      written.set(String(order.id), upsert.inserted);
    },
  });

  for (const id of outcome.succeededIds) {
    if (written.get(id)) result.inserted += 1;
    else result.updated += 1;
  }
  if (outcome.failedId) {
    result.skipped += 1;
    result.errors.push(`Order ${outcome.failedId}: ${outcome.error || 'upsert failed'}`);
  }

  const priorRetry = await readRetryIds(userId, 'woocommerce', platform);
  const nextRetry = nextRetryIds(
    priorRetry,
    [...outcome.succeededIds, ...intentionallySkipped],
    outcome.failedId,
  );
  await writeRetryIds(userId, 'woocommerce', platform, nextRetry);

  // Cursor stays put when any row failed, and when this is a dated manual import.
  if (!dateRange && !outcome.failedId) {
    await setSyncState(userId, 'woocommerce', platform, syncedAt);
    if (opts?.ranCreatedCatchup) {
      await setSyncState(userId, 'woocommerce', catchupSyncStoreKey(platform), syncedAt);
    }
  }
  return result;
}

/** Hub owner that has Woo credentials for this store (cron owner list). */
export async function resolveWooWebhookOwnerId(
  platform: WooStoreConfig['platform'],
): Promise<{ userId: number; store: WooStoreConfig } | null> {
  const ownerIds = await listHubCronOwnerUserIds();
  for (const userId of ownerIds) {
    const store = (await getWooStoreConfigs(userId)).find((s) => s.platform === platform);
    if (store) return { userId, store };
  }
  return null;
}

/** Ingest one Woo order pushed from a webhook (no date-range filter). */
export async function ingestWooWebhookOrder(
  userId: number,
  platform: WooStoreConfig['platform'],
  order: WooOrder,
): Promise<HubSyncResult> {
  let row = order;
  if (!row.line_items?.length && row.id) {
    const store = (await getWooStoreConfigs(userId)).find((s) => s.platform === platform);
    if (store) row = await fetchWooOrderById(store, row.id);
  }
  return ingestWooOrders(userId, platform, [row]);
}

export async function syncAllWooStores(userId: number, dateRange?: HubImportDateRange): Promise<HubSyncResult[]> {
  const stores = await getWooStoreConfigs(userId);
  const results: HubSyncResult[] = [];
  for (const store of stores) {
    results.push(await syncWooStore(userId, store, dateRange));
  }
  return results;
}

export type ClickUpSyncDeps = {
  credentials?: { api_token: string; list_id: string };
  fetchTasks?: typeof fetchClickUpListTasks;
  fetchTask?: typeof fetchClickUpTask;
  upsertOrder?: WooUpsert;
  ensurePrep?: (userId: number, orderId: number) => Promise<unknown>;
};

const CLICKUP_TASK_STORE = 'tasks';

export async function syncClickUpTasks(
  userId: number,
  dateRange?: HubImportDateRange,
  deps?: ClickUpSyncDeps,
): Promise<HubSyncResult> {
  const result: HubSyncResult = {
    platform: 'clickup',
    fetched: 0,
    inserted: 0,
    updated: 0,
    skipped: 0,
    linked: 0,
    errors: [],
  };

  const creds = deps?.credentials ?? (await getClickUpCredentials(userId));
  if (!deps?.credentials && !(await clickupConfigured(userId))) {
    result.errors.push('ClickUp is not configured. Add API token and List ID in Settings → Integrations.');
    return result;
  }

  const fetchTasks = deps?.fetchTasks ?? fetchClickUpListTasks;
  const fetchTask = deps?.fetchTask ?? fetchClickUpTask;
  const upsertOrder = deps?.upsertOrder ?? upsertHubOrder;
  const ensurePrep = deps?.ensurePrep ?? ensurePrepFromWeddingOrder;
  const lastSync = await getSyncState(userId, 'clickup', CLICKUP_TASK_STORE);
  const priorRetry = await readRetryIds(userId, 'clickup', CLICKUP_TASK_STORE);

  let retryTasks: ClickUpTask[] = [];
  const goneIds: string[] = [];
  if (!dateRange && priorRetry.length > 0) {
    for (const id of priorRetry) {
      try {
        retryTasks.push(await fetchTask(creds.api_token, id));
      } catch (err) {
        if (err instanceof ClickUpApiError && err.status === 404) {
          goneIds.push(id);
          continue;
        }
        result.errors.push(err instanceof Error ? err.message : 'ClickUp fetch failed');
        const kept = nextRetryIds(priorRetry, goneIds, null);
        await writeRetryIds(userId, 'clickup', CLICKUP_TASK_STORE, kept);
        return result;
      }
    }
  }

  let windowTasks: ClickUpTask[];
  try {
    windowTasks = await fetchTasks(creds, {
      include_closed: true,
      date_updated_gt: dateRange ? undefined : clickUpIncrementalDateUpdatedGt(lastSync),
    });
  } catch (err) {
    result.errors.push(err instanceof Error ? err.message : 'ClickUp fetch failed');
    if (goneIds.length > 0) {
      await writeRetryIds(userId, 'clickup', CLICKUP_TASK_STORE, nextRetryIds(priorRetry, goneIds, null));
    }
    return result;
  }

  let tasks = mergeRetryFirst(retryTasks, windowTasks, (task) => task.id);
  if (dateRange) {
    tasks = tasks.filter((t) => {
      const created = clickUpMsToDateYmd(t.date_created);
      if (!created) return true;
      return orderCreatedInRange(created, dateRange);
    });
  }

  result.fetched = tasks.length;
  const syncedAt = new Date().toISOString();
  const written = new Map<string, boolean>();
  const outcome = await writeHubSyncBatches({
    items: tasks,
    idOf: (task) => task.id,
    transaction: (fn) => db.transaction(fn),
    write: async (task) => {
      const upsert = await upsertOrder(userId, mapClickUpTaskToUpsert(task));
      written.set(task.id, upsert.inserted);
      try {
        await ensurePrep(userId, upsert.id);
      } catch {
        // Prep can be caught up later. A prep miss must not skip the order.
      }
    },
  });

  for (const id of outcome.succeededIds) {
    if (written.get(id)) result.inserted += 1;
    else result.updated += 1;
  }
  if (outcome.failedId) {
    result.skipped += 1;
    result.errors.push(`Task ${outcome.failedId}: ${outcome.error || 'upsert failed'}`);
  }

  const nextRetry = nextRetryIds(
    priorRetry,
    [...outcome.succeededIds, ...goneIds],
    outcome.failedId,
  );
  await writeRetryIds(userId, 'clickup', CLICKUP_TASK_STORE, nextRetry);

  // A failed task keeps the previous cursor, including when that task is never updated again.
  if (!dateRange && !outcome.failedId) {
    await setSyncState(userId, 'clickup', CLICKUP_TASK_STORE, syncedAt);
  }

  return result;
}

export async function importHubPlatform(
  userId: number,
  platform: 'nestiee' | 'honour' | 'honour_en' | 'cupmoka' | 'quickbooks' | 'clickup',
  dateRange?: HubImportDateRange
): Promise<HubSyncResult> {
  if (platform === 'clickup') {
    return await syncClickUpTasks(userId, dateRange);
  }
  if (platform === 'quickbooks') {
    return await syncQuickBooksInvoices(userId, dateRange);
  }

  const store = (await getWooStoreConfigs(userId)).find((s) => s.platform === platform);
  if (!store) {
    return {
      platform,
      fetched: 0,
      inserted: 0,
      updated: 0,
      skipped: 0,
      linked: 0,
      errors: ['Store is not configured. Add API keys in Settings → API Integrations.'],
    };
  }

  return await syncWooStore(userId, store, dateRange);
}

export interface QuickBooksTokenRow {
  user_id: number;
  access_token: string;
  refresh_token: string;
  expires_at: string;
  realm_id: string;
}

export async function quickbooksConfigured(userId: number): Promise<boolean> {
  const creds = await getQuickBooksCredentials(userId);
  return Boolean(creds.client_id && creds.client_secret);
}

export async function quickbooksRedirectUri(userId: number, requestOrigin?: string): Promise<string> {
  const fromSettings = (await getQuickBooksCredentials(userId)).redirect_uri.trim();
  if (fromSettings) return fromSettings;
  if (process.env.QUICKBOOKS_REDIRECT_URI) return process.env.QUICKBOOKS_REDIRECT_URI;
  const base = requestOrigin || process.env.APP_URL || 'http://localhost:3000';
  return `${base.replace(/\/$/, '')}/api/integrations/quickbooks/callback`;
}

export async function quickbooksApiBase(userId: number): Promise<string> {
  const env = (await getQuickBooksCredentials(userId)).environment;
  return env === 'production'
    ? 'https://quickbooks.api.intuit.com'
    : 'https://sandbox-quickbooks.api.intuit.com';
}

export async function getQuickBooksAuthUrl(userId: number, requestOrigin?: string): Promise<string> {
  const creds = await getQuickBooksCredentials(userId);
  if (!creds.client_id) throw new Error('QuickBooks Client ID is not configured');

  const redirectUri = await quickbooksRedirectUri(userId, requestOrigin);
  const state = Buffer.from(JSON.stringify({ userId })).toString('base64url');
  const params = new URLSearchParams({
    client_id: creds.client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'com.intuit.quickbooks.accounting',
    state,
  });
  return `https://appcenter.intuit.com/connect/oauth2?${params.toString()}`;
}

export async function saveQuickBooksTokens(
  userId: number,
  tokens: { access_token: string; refresh_token: string; expires_in: number; realmId: string }
): Promise<void> {
  const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString();
  await db.prepare(
    `INSERT INTO integration_tokens (user_id, provider, access_token, refresh_token, expires_at, realm_id, updated_at)
     VALUES (?, 'quickbooks', ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(user_id, provider) DO UPDATE SET
       access_token = excluded.access_token,
       refresh_token = excluded.refresh_token,
       expires_at = excluded.expires_at,
       realm_id = excluded.realm_id,
       updated_at = datetime('now')`
  ).run(userId, tokens.access_token, tokens.refresh_token, expiresAt, tokens.realmId);
}

export async function getQuickBooksTokens(userId: number): Promise<QuickBooksTokenRow | null> {
  const row = await db
    .prepare(
      `SELECT user_id, access_token, refresh_token, expires_at, realm_id
       FROM integration_tokens WHERE user_id = ? AND provider = 'quickbooks'`
    )
    .get(userId) as QuickBooksTokenRow | undefined;
  return row || null;
}

export async function isQuickBooksConnected(userId: number): Promise<boolean> {
  return Boolean((await getQuickBooksTokens(userId))?.refresh_token);
}

export async function exchangeQuickBooksCode(
  userId: number,
  code: string,
  redirectUri: string
): Promise<{ access_token: string; refresh_token: string; expires_in: number }> {
  const creds = await getQuickBooksCredentials(userId);
  if (!creds.client_id || !creds.client_secret) throw new Error('QuickBooks credentials not configured');

  const basic = Buffer.from(`${creds.client_id}:${creds.client_secret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: redirectUri,
  });

  const res = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });

  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!res.ok || !json.access_token || !json.refresh_token) {
    throw new Error(json.error || `QuickBooks token exchange failed (${res.status})`);
  }
  return {
    access_token: json.access_token,
    refresh_token: json.refresh_token,
    expires_in: json.expires_in || 3600,
  };
}

async function refreshQuickBooksAccessToken(userId: number, row: QuickBooksTokenRow): Promise<string> {
  const creds = await getQuickBooksCredentials(userId);
  if (!creds.client_id || !creds.client_secret) throw new Error('QuickBooks credentials not configured');

  const basic = Buffer.from(`${creds.client_id}:${creds.client_secret}`).toString('base64');
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: row.refresh_token,
  });

  const res = await fetch('https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: body.toString(),
  });

  const json = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
  };
  if (!res.ok || !json.access_token) {
    throw new Error(json.error || 'QuickBooks token refresh failed — reconnect OAuth');
  }

  await saveQuickBooksTokens(userId, {
    access_token: json.access_token,
    refresh_token: json.refresh_token || row.refresh_token,
    expires_in: json.expires_in || 3600,
    realmId: row.realm_id,
  });
  return json.access_token;
}

export async function getValidQuickBooksAccessToken(userId: number): Promise<{ token: string; realmId: string }> {
  const row = await getQuickBooksTokens(userId);
  if (!row) throw new Error('QuickBooks is not connected');

  const expires = new Date(row.expires_at).getTime();
  if (Date.now() < expires - 60_000) {
    return { token: row.access_token, realmId: row.realm_id };
  }
  const token = await refreshQuickBooksAccessToken(userId, row);
  return { token, realmId: row.realm_id };
}

interface QbInvoice {
  Id: string;
  DocNumber?: string;
  TxnDate?: string;
  DueDate?: string;
  TotalAmt?: number;
  Balance?: number;
  CustomerRef?: { name?: string; value?: string };
  MetaData?: { CreateTime?: string; LastUpdatedTime?: string };
  BillEmail?: { Address?: string };
}

function mapQbInvoiceStatus(balance: number, total: number): 'draft' | 'sent' | 'paid' | 'overdue' {
  if (balance <= 0 && total > 0) return 'paid';
  if (balance > 0 && balance < total) return 'sent';
  return 'sent';
}

async function allocateQbSystemNo(userId: number, qbId: string): Promise<string> {
  const existing = await db
    .prepare(
      `SELECT system_order_no FROM invoices
       WHERE user_id = ? AND source_platform = 'quickbooks' AND original_order_id = ?`
    )
    .get(userId, qbId) as { system_order_no: string | null } | undefined;
  if (existing?.system_order_no) return existing.system_order_no;

  const row = await db
    .prepare("SELECT next_serial FROM hub_order_sequences WHERE user_id = ? AND platform = 'quickbooks'")
    .get(userId) as { next_serial: number } | undefined;
  let serial = row?.next_serial ?? 1001;
  if (!row) {
    await db.prepare('INSERT INTO hub_order_sequences (user_id, platform, next_serial) VALUES (?, ?, ?)').run(
      userId,
      'quickbooks',
      serial + 1
    );
  } else {
    await db.prepare('UPDATE hub_order_sequences SET next_serial = ? WHERE user_id = ? AND platform = ?').run(
      serial + 1,
      userId,
      'quickbooks'
    );
  }
  return `${HUB_PLATFORM_PREFIX.quickbooks}-${serial}`;
}

export async function syncQuickBooksInvoices(userId: number, dateRange?: HubImportDateRange): Promise<HubSyncResult> {
  const result: HubSyncResult = {
    platform: 'quickbooks',
    fetched: 0,
    inserted: 0,
    updated: 0,
    skipped: 0,
    linked: 0,
    errors: [],
  };

  const { token, realmId } = await getValidQuickBooksAccessToken(userId);
  const lastSync = await getSyncState(userId, 'quickbooks', 'invoices');
  let query: string;
  if (dateRange) {
    query = `select * from Invoice where TxnDate >= '${dateRange.dateFrom}' and TxnDate <= '${dateRange.dateTo}' MAXRESULTS 1000`;
  } else if (lastSync) {
    query = `select * from Invoice where MetaData.LastUpdatedTime > '${lastSync}' MAXRESULTS 1000`;
  } else {
    query = 'select * from Invoice MAXRESULTS 1000';
  }

  const url = `${await quickbooksApiBase(userId)}/v3/company/${realmId}/query?query=${encodeURIComponent(query)}`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
    cache: 'no-store',
  });

  const json = (await res.json()) as {
    QueryResponse?: { Invoice?: QbInvoice[] };
    Fault?: { Error?: { Message?: string }[] };
  };

  if (!res.ok) {
    const msg = json.Fault?.Error?.[0]?.Message || `QuickBooks API error (${res.status})`;
    result.errors.push(msg);
    return result;
  }

  const invoices = json.QueryResponse?.Invoice || [];
  result.fetched = invoices.length;
  const syncedAt = new Date().toISOString();

  await db.transaction(async () => {
    for (const inv of invoices) {
      try {
        const total = Number(inv.TotalAmt) || 0;
        const balance = Number(inv.Balance ?? total);
        const systemNo = await allocateQbSystemNo(userId, inv.Id);
        const docNumber = inv.DocNumber || null;
        const customerName =
          normalizeCustomerName(inv.CustomerRef?.name || '') || 'QuickBooks Customer';
        const txnDate = (inv.TxnDate || new Date().toISOString().slice(0, 10)).slice(0, 10);
        const issueDate = txnDate;
        const dueDate = (inv.DueDate || inv.TxnDate || new Date().toISOString().slice(0, 10)).slice(0, 10);

        let orderId = await findOrderForQuickBooksInvoice(userId, {
          docNumber,
          customerName,
          totalAmount: total,
          txnDate,
        });
        const wasLinked = Boolean(orderId);

        if (!orderId) {
          const orderUpsert = await upsertHubOrder(userId, {
            source_platform: 'quickbooks',
            original_order_id: inv.Id,
            customer_name: customerName,
            total_amount: total,
            status: mapQbInvoiceStatus(balance, total) === 'paid' ? '已寄出 SENT' : 'IN PROGRESS 安排中',
            created_at: (inv.MetaData?.CreateTime || `${issueDate} 00:00:00`).replace('T', ' ').slice(0, 19),
            customer_email: inv.BillEmail?.Address || null,
            description: docNumber ? `QuickBooks invoice ${docNumber}` : `QuickBooks invoice ${systemNo}`,
            external_po_number: docNumber,
            raw_payload: inv as unknown as Record<string, unknown>,
          });
          orderId = orderUpsert.id;
        }

        const upsert = await upsertHubInvoice(userId, {
          source_platform: 'quickbooks',
          original_order_id: inv.Id,
          system_order_no: systemNo,
          customer_name: customerName,
          total_amount: total,
          status: mapQbInvoiceStatus(balance, total),
          issue_date: issueDate,
          due_date: dueDate,
          customer_email: inv.BillEmail?.Address || null,
          invoice_number: docNumber || systemNo,
          order_id: orderId,
          raw_payload: inv as unknown as Record<string, unknown>,
        });
        if (upsert.inserted) result.inserted += 1;
        else result.updated += 1;
        if (wasLinked) result.linked += 1;
      } catch (err) {
        result.skipped += 1;
        result.errors.push(`Invoice ${inv.Id}: ${err instanceof Error ? err.message : 'upsert failed'}`);
      }
    }
    if (!dateRange) {
      await setSyncState(userId, 'quickbooks', 'invoices', syncedAt);
    }
  });
  return result;
}
