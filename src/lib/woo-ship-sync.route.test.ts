import { beforeEach, describe, expect, it, vi } from 'vitest';

const { syncNestieeWooCommerce, resolveNestieeWooShipUserId, getSessionFromRequest, getDataOwnerId } = vi.hoisted(
  () => ({
    syncNestieeWooCommerce: vi.fn(),
    resolveNestieeWooShipUserId: vi.fn(async (id: number) => id),
    getSessionFromRequest: vi.fn(),
    getDataOwnerId: vi.fn(async () => 7),
  }),
);

vi.mock('@/lib/auth', () => ({ getSessionFromRequest }));
vi.mock('@/lib/org-server', () => ({ getDataOwnerId }));
vi.mock('@/lib/api-guard', () => ({ denyReadOnlyWrite: () => null }));
vi.mock('@/lib/woo-ship-sync', () => ({ syncNestieeWooCommerce, resolveNestieeWooShipUserId }));

import { POST } from '@/app/api/orders/woo-ship/sync/route';

const session = {
  userId: 3,
  email: 'vanessa@example.com',
  name: 'Vanessa',
  role: 'admin' as const,
  permissions: ['orders' as const],
  readOnlySections: [],
  ownerUserId: 7,
};

describe('POST /api/orders/woo-ship/sync', () => {
  beforeEach(() => {
    syncNestieeWooCommerce.mockReset();
    resolveNestieeWooShipUserId.mockReset();
    getSessionFromRequest.mockReset();
    getDataOwnerId.mockReset();
    getDataOwnerId.mockResolvedValue(7);
    resolveNestieeWooShipUserId.mockImplementation(async (id: number) => id);
    getSessionFromRequest.mockResolvedValue(session);
  });

  it('calls the Nestiee sync for the resolved owner and returns success', async () => {
    resolveNestieeWooShipUserId.mockResolvedValue(9);
    syncNestieeWooCommerce.mockResolvedValue({
      user_id: 9,
      platform: 'nestiee',
      source: 'woocommerce',
      mode: 'incremental',
      ok: true,
      result: {
        platform: 'nestiee',
        fetched: 4,
        inserted: 1,
        updated: 2,
        skipped: 1,
        linked: 0,
        errors: [],
      },
    });

    const res = await POST(new Request('http://localhost/api/orders/woo-ship/sync', { method: 'POST' }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.platform).toBe('nestiee');
    expect(body.source).toBe('woocommerce');
    expect(body.result).toMatchObject({ fetched: 4, inserted: 1, updated: 2 });
    expect(getDataOwnerId).toHaveBeenCalledWith(session);
    expect(resolveNestieeWooShipUserId).toHaveBeenCalledWith(7);
    expect(syncNestieeWooCommerce).toHaveBeenCalledTimes(1);
    expect(syncNestieeWooCommerce).toHaveBeenCalledWith(9);
  });

  it('does not sync without a session', async () => {
    getSessionFromRequest.mockResolvedValue(null);
    const res = await POST(new Request('http://localhost/api/orders/woo-ship/sync', { method: 'POST' }));
    expect(res.status).toBe(401);
    expect(syncNestieeWooCommerce).not.toHaveBeenCalled();
  });
});
