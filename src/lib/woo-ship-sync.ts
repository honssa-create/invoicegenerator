import db from './db';
import type { HubSyncResult } from './hub';
import { ingestWooOrders, syncWooStore } from './hub-sync';
import { listHubCronOwnerUserIds } from './hub-server';
import { storedReceiptDate } from './ship-dashboards';
import {
  fetchWooOrderById,
  getWooStoreConfigs,
  getWooStoreSetupIssue,
  type WooOrder,
  type WooStoreConfig,
} from './woocommerce';

const NOT_CONFIGURED =
  'Nestiee WooCommerce is not configured. Add the store keys under Settings → API Integrations.';

export interface WooShipSyncOutcome {
  user_id: number;
  platform: 'nestiee';
  /** Incremental WooCommerce REST pull (modified + recent created). Not ClickUp. */
  source: 'woocommerce';
  mode: 'incremental';
  ok: boolean;
  result: HubSyncResult | null;
  error?: string;
}

export interface UndatedRefreshResult {
  checked: number;
  errors: string[];
}

export interface WooShipSyncDeps {
  setupIssue?: (userId: number) => Promise<string | null>;
  getStore?: (userId: number) => Promise<WooStoreConfig | null>;
  syncStore?: typeof syncWooStore;
  refreshUndated?: (userId: number, store: WooStoreConfig) => Promise<UndatedRefreshResult>;
  nestieeConfigured?: (userId: number) => Promise<boolean>;
  cronOwnerIds?: () => Promise<number[]>;
}

async function nestieeConfigured(userId: number): Promise<boolean> {
  const stores = await getWooStoreConfigs(userId);
  return stores.some((store) => store.platform === 'nestiee');
}

/**
 * The account whose Nestiee keys the working hub sync already uses.
 * Prefer the signed-in data owner when that account has the store.
 * Otherwise use the same owner list as `/api/cron/hub-sync` (database
 * Settings for that user, with the same `WOOCOMMERCE_NESTIEE_*` env fallback).
 */
export async function resolveNestieeWooShipUserId(
  preferredUserId: number,
  deps?: Pick<WooShipSyncDeps, 'nestieeConfigured' | 'cronOwnerIds'>,
): Promise<number> {
  const configured = deps?.nestieeConfigured ?? nestieeConfigured;
  if (await configured(preferredUserId)) return preferredUserId;
  const ownerIds = deps?.cronOwnerIds ?? listHubCronOwnerUserIds;
  for (const id of await ownerIds()) {
    if (await configured(id)) return id;
  }
  return preferredUserId;
}

/** Nestiee processing orders with no stored receipt date. Their Woo ids. */
export async function listUndatedNestieeWooIds(userId: number): Promise<number[]> {
  const rows = (await db
    .prepare(
      `SELECT original_order_id, due_date, fields_json
       FROM orders
       WHERE user_id = ?
         AND source_platform = 'nestiee'
         AND LOWER(COALESCE(status, '')) = 'processing'`,
    )
    .all(userId)) as { original_order_id: string | null; due_date: string | null; fields_json: string | null }[];
  const ids: number[] = [];
  for (const row of rows) {
    let fields: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(row.fields_json || '{}');
      if (parsed && typeof parsed === 'object') fields = parsed as Record<string, unknown>;
    } catch {
      fields = {};
    }
    if (storedReceiptDate(fields, row.due_date)) continue;
    const id = Number(row.original_order_id);
    if (Number.isInteger(id) && id > 0) ids.push(id);
  }
  return ids.slice(0, 40);
}

/**
 * Re-read undated Nestiee orders by Woo id. A status that changed to
 * wedding-confirmed is not in the mapped ecommerce set, so the incremental
 * pull used to skip it and leave `processing` behind. This records the raw slug.
 */
export async function refreshUndatedNestieeStatuses(
  ownerId: number,
  store: WooStoreConfig,
  deps?: {
    listUndatedWooIds?: (userId: number) => Promise<number[]>;
    fetchOrderById?: (store: WooStoreConfig, orderId: number) => Promise<WooOrder>;
    ingest?: typeof ingestWooOrders;
  },
): Promise<UndatedRefreshResult> {
  const list = deps?.listUndatedWooIds ?? listUndatedNestieeWooIds;
  const fetchOrderById = deps?.fetchOrderById ?? fetchWooOrderById;
  const ingest = deps?.ingest ?? ingestWooOrders;
  const ids = await list(ownerId);
  const errors: string[] = [];
  const orders: WooOrder[] = [];
  for (const id of ids) {
    try {
      orders.push(await fetchOrderById(store, id));
    } catch (err) {
      errors.push(`Order ${id}: ${err instanceof Error ? err.message : 'fetch failed'}`);
    }
  }
  if (orders.length) {
    const ingested = await ingest(ownerId, 'nestiee', orders);
    errors.push(...ingested.errors);
  }
  return { checked: ids.length, errors };
}

async function defaultNestieeStore(userId: number): Promise<WooStoreConfig | null> {
  const stores = await getWooStoreConfigs(userId);
  return stores.find((store) => store.platform === 'nestiee') ?? null;
}

/**
 * Pull the latest Nestiee orders from WooCommerce into InvoiceFlow.
 * Uses the same incremental `syncWooStore` path as Order Hub “Sync now”:
 * orders modified in the overlap window, plus Nestiee orders created in the
 * recent window. ClickUp, Honour, and the other stores are not touched.
 */
export async function syncNestieeWooCommerce(
  ownerId: number,
  deps?: WooShipSyncDeps,
): Promise<WooShipSyncOutcome> {
  const base = {
    user_id: ownerId,
    platform: 'nestiee' as const,
    source: 'woocommerce' as const,
    mode: 'incremental' as const,
  };
  const setupIssue = deps?.setupIssue ?? ((id: number) => getWooStoreSetupIssue(id, 'nestiee'));
  const issue = await setupIssue(ownerId);
  if (issue) {
    return {
      ...base,
      ok: false,
      result: null,
      error: issue === 'not_configured' ? NOT_CONFIGURED : issue,
    };
  }

  const getStore = deps?.getStore ?? defaultNestieeStore;
  const store = await getStore(ownerId);
  if (!store || store.platform !== 'nestiee') {
    return { ...base, ok: false, result: null, error: NOT_CONFIGURED };
  }

  const syncStore = deps?.syncStore ?? syncWooStore;
  const result = await syncStore(ownerId, store);
  let refreshErrors: string[] = [];
  if (deps?.refreshUndated) {
    refreshErrors = (await deps.refreshUndated(ownerId, store)).errors;
  } else if (!deps?.syncStore) {
    refreshErrors = (await refreshUndatedNestieeStatuses(ownerId, store)).errors;
  }
  const mainFailed =
    result.errors.length > 0 && result.fetched === 0 && result.inserted === 0 && result.updated === 0;
  const errors = [...result.errors, ...refreshErrors.filter((item) => !result.errors.includes(item))];
  return {
    ...base,
    ok: !mainFailed,
    result: { ...result, errors },
    error: mainFailed ? result.errors[0] : undefined,
  };
}

export async function syncNestieeWooForCronOwners(deps?: WooShipSyncDeps): Promise<{
  owners: number[];
  results: WooShipSyncOutcome[];
  errors: string[];
}> {
  const ownerIds = await listHubCronOwnerUserIds();
  const results: WooShipSyncOutcome[] = [];
  for (const ownerId of ownerIds) {
    results.push(await syncNestieeWooCommerce(ownerId, deps));
  }
  return {
    owners: ownerIds,
    results,
    errors: results.flatMap((row) => {
      const fromResult = row.result?.errors ?? [];
      return row.error ? [row.error, ...fromResult.filter((item) => item !== row.error)] : fromResult;
    }),
  };
}
