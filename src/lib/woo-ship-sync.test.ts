import { readFileSync } from 'fs';
import path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WooStoreConfig } from './woocommerce';
import { resolveNestieeWooShipUserId, syncNestieeWooCommerce } from './woo-ship-sync';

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

  it('reads the same Nestiee setting names as the hub sync', () => {
    const settings = readFileSync(path.resolve(__dirname, 'integration-settings-server.ts'), 'utf8');
    const button = readFileSync(path.resolve(__dirname, 'woo-ship-sync.ts'), 'utf8');
    const hub = readFileSync(path.resolve(__dirname, '../app/api/hub/import/[platform]/sync-now/route.ts'), 'utf8');
    expect(settings).toContain("nestiee: 'NESTIEE'");
    expect(settings).toContain('WOOCOMMERCE_${key}_URL');
    expect(settings).toContain('WOOCOMMERCE_${key}_KEY');
    expect(settings).toContain('WOOCOMMERCE_${key}_SECRET');
    expect(button).toContain('getWooStoreSetupIssue');
    expect(button).toContain('getWooStoreConfigs');
    expect(button).toContain('syncWooStore');
    expect(hub).toContain('getWooStoreSetupIssue');
    expect(hub).toContain('syncWooStore');
  });

  it('uses the hub owner when the signed-in account has no Nestiee store', async () => {
    const ownerId = await resolveNestieeWooShipUserId(4, {
      nestieeConfigured: async (id) => id === 9,
      cronOwnerIds: async () => [4, 9],
    });
    expect(ownerId).toBe(9);
    const same = await resolveNestieeWooShipUserId(9, {
      nestieeConfigured: async (id) => id === 9,
      cronOwnerIds: async () => [4, 9],
    });
    expect(same).toBe(9);
  });

  it('pulls a mocked Nestiee WooCommerce response and reports success', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      const href = String(url);
      expect(href).toContain('https://nestiee.com.hk/wp-json/wc/v3/orders');
      expect(href).toContain('consumer_key=ck_test');
      expect(href).not.toContain('honour.com.hk');
      return new Response(
        JSON.stringify([
          {
            id: 12477,
            number: '12477',
            status: 'processing',
            total: '128',
            date_created: '2026-12-20T02:00:00',
            date_modified: '2026-12-20T02:00:00',
            billing: { first_name: 'Vera', last_name: 'Cheung' },
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const outcome = await syncNestieeWooCommerce(7, {
        setupIssue: async () => null,
        getStore: async () => store,
        refreshUndated: async () => ({ checked: 0, errors: [] }),
        syncStore: async (userId, storeConfig) => {
          const { fetchWooOrders } = await import('./woocommerce');
          const orders = await fetchWooOrders(storeConfig, { modifiedAfter: '2026-12-01T00:00:00Z' });
          expect(userId).toBe(7);
          expect(storeConfig.platform).toBe('nestiee');
          expect(orders.map((order) => order.status)).toEqual(['processing']);
          return {
            platform: 'nestiee',
            fetched: orders.length,
            inserted: 1,
            updated: 0,
            skipped: 0,
            linked: 0,
            errors: [],
          };
        },
      });
      expect(fetchMock).toHaveBeenCalled();
      expect(outcome.ok).toBe(true);
      expect(outcome.platform).toBe('nestiee');
      expect(outcome.source).toBe('woocommerce');
      expect(outcome.result).toMatchObject({ fetched: 1, inserted: 1 });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
