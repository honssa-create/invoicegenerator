import { describe, expect, it, vi } from 'vitest';
import type { WooStoreConfig } from './woocommerce';
import { syncNestieeWooCommerce } from './woo-ship-sync';

const store: WooStoreConfig = {
  platform: 'nestiee',
  label: 'nestiee.com.hk',
  storeUrl: 'https://nestiee.com.hk',
  consumerKey: 'ck_test',
  consumerSecret: 'cs_test',
};

describe('syncNestieeWooCommerce', () => {
  it('pulls the Nestiee WooCommerce store and does not call another platform', async () => {
    const syncStore = vi.fn(async () => ({
      platform: 'nestiee',
      fetched: 4,
      inserted: 1,
      updated: 2,
      skipped: 1,
      linked: 0,
      errors: [],
    }));

    const outcome = await syncNestieeWooCommerce(7, {
      setupIssue: async () => null,
      getStore: async () => store,
      syncStore,
    });

    expect(syncStore).toHaveBeenCalledTimes(1);
    expect(syncStore.mock.calls[0][0]).toBe(7);
    expect(syncStore.mock.calls[0][1]).toEqual(store);
    expect(syncStore.mock.calls[0][1].platform).toBe('nestiee');
    expect(outcome).toMatchObject({
      user_id: 7,
      platform: 'nestiee',
      source: 'woocommerce',
      mode: 'incremental',
      ok: true,
      result: { fetched: 4, inserted: 1, updated: 2 },
    });
  });

  it('stops before any store pull when Nestiee WooCommerce is not configured', async () => {
    const syncStore = vi.fn();
    const outcome = await syncNestieeWooCommerce(7, {
      setupIssue: async () => 'not_configured',
      getStore: async () => store,
      syncStore,
    });
    expect(syncStore).not.toHaveBeenCalled();
    expect(outcome.ok).toBe(false);
    expect(outcome.result).toBeNull();
    expect(outcome.error).toMatch(/WooCommerce/);
  });

  it('reports a WooCommerce fetch failure', async () => {
    const outcome = await syncNestieeWooCommerce(7, {
      setupIssue: async () => null,
      getStore: async () => store,
      syncStore: async () => ({
        platform: 'nestiee',
        fetched: 0,
        inserted: 0,
        updated: 0,
        skipped: 0,
        linked: 0,
        errors: ['WooCommerce API 401'],
      }),
    });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe('WooCommerce API 401');
  });
});
