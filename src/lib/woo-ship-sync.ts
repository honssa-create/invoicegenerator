import type { HubSyncResult } from './hub';
import { syncWooStore } from './hub-sync';
import { listHubCronOwnerUserIds } from './hub-server';
import { getWooStoreConfigs, getWooStoreSetupIssue, type WooStoreConfig } from './woocommerce';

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

export interface WooShipSyncDeps {
  setupIssue?: (userId: number) => Promise<string | null>;
  getStore?: (userId: number) => Promise<WooStoreConfig | null>;
  syncStore?: typeof syncWooStore;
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
  const failed =
    result.errors.length > 0 && result.fetched === 0 && result.inserted === 0 && result.updated === 0;
  return {
    ...base,
    ok: !failed,
    result,
    error: failed ? result.errors[0] : undefined,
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
