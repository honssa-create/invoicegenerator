import { describe, expect, it } from 'vitest';
import { ClickUpApiError, type ClickUpTask } from './clickup';
import {
  HUB_CLICKUP_SYNC_UPDATED_OVERLAP_MS,
  clickUpIncrementalDateUpdatedGt,
  mergeRetryFirst,
  nextRetryIds,
  parseRetryIds,
  writeHubSyncBatches,
} from './hub-sync-batch';
import {
  HUB_WOO_SYNC_MODIFIED_OVERLAP_DAYS,
  NESTIEE_WOO_CREATED_CATCHUP_DAYS,
  NESTIEE_WOO_RECENT_CREATED_SYNC_DAYS,
} from './hub-sync';

describe('hub sync cursor rules', () => {
  it('keeps the Woo and Nestiee overlap windows', () => {
    expect(HUB_WOO_SYNC_MODIFIED_OVERLAP_DAYS).toBe(7);
    expect(NESTIEE_WOO_RECENT_CREATED_SYNC_DAYS).toBe(7);
    expect(NESTIEE_WOO_CREATED_CATCHUP_DAYS).toBe(90);
  });

  it('pulls the ClickUp window back so a nearby update is seen again', () => {
    const cursor = '2026-12-12T00:00:00.000Z';
    const gt = Number(clickUpIncrementalDateUpdatedGt(cursor));
    expect(gt).toBe(Date.parse(cursor) - HUB_CLICKUP_SYNC_UPDATED_OVERLAP_MS);
    expect(clickUpIncrementalDateUpdatedGt(null)).toBeUndefined();
  });

  it('puts the failed id first and drops it only after a successful write', () => {
    expect(nextRetryIds([], ['a'], 'b')).toEqual(['b']);
    expect(nextRetryIds(['b', 'c'], ['b'], null)).toEqual(['c']);
    expect(nextRetryIds(['b'], ['b'], null)).toEqual([]);
    expect(parseRetryIds('["b","b"," "]')).toEqual(['b']);
  });

  it('retries the failed source before the incremental window and does not duplicate it', () => {
    const merged = mergeRetryFirst([{ id: 'b' }], [{ id: 'b' }, { id: 'c' }], (row) => row.id);
    expect(merged.map((row) => row.id)).toEqual(['b', 'c']);
  });

  it('does not write rows past a failed one, and the next batch retries that id', async () => {
    const store = new Map<string, number>();
    let failB = true;
    const transaction = async <T>(fn: () => Promise<T>): Promise<T> => {
      const snapshot = new Map(store);
      try {
        return await fn();
      } catch (err) {
        store.clear();
        for (const [key, value] of Array.from(snapshot.entries())) store.set(key, value);
        throw err;
      }
    };
    const write = async (id: string) => {
      if (id === 'b' && failB) throw new Error('write failed');
      store.set(id, (store.get(id) || 0) + 1);
    };
    const first = await writeHubSyncBatches({
      items: ['a', 'b', 'c'],
      idOf: (id) => id,
      write,
      transaction,
      batchSize: 10,
    });
    expect(first.failedId).toBe('b');
    expect(first.succeededIds).toEqual(['a']);
    expect(Array.from(store.keys())).toEqual(['a']);
    expect(nextRetryIds([], first.succeededIds, first.failedId)).toEqual(['b']);

    failB = false;
    const second = await writeHubSyncBatches({
      items: ['b'],
      idOf: (id) => id,
      write,
      transaction,
      batchSize: 10,
    });
    expect(second.failedId).toBeNull();
    expect(store.get('a')).toBe(1);
    expect(store.get('b')).toBe(1);
    expect(store.has('c')).toBe(false);
    await writeHubSyncBatches({
      items: ['a', 'b'],
      idOf: (id) => id,
      write,
      transaction,
    });
    expect(store.size).toBe(2);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const HUB_USER = 99971;

describe.skipIf(!hasDb)('hub sync missed-order protection', () => {
  it('does not advance ClickUp when the list fetch fails, and retries a failed task that is never updated again', async () => {
    const db = (await import('./db')).default;
    const { getSyncState } = await import('./hub-server');
    const { hubRetryStoreKey } = await import('./hub-sync-batch');
    const { syncClickUpTasks } = await import('./hub-sync');
    await db.prepare('DELETE FROM integration_sync_state WHERE user_id = ?').run(HUB_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(HUB_USER);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      HUB_USER,
      'hub-retry@example.com',
      'hash',
      'Hub Retry',
    );

    const oldTask = {
      id: 'old-task',
      name: '12100 Old',
      date_updated: '1000',
      date_created: '1000',
      status: { status: 'to do' },
    } as ClickUpTask;
    const written: string[] = [];
    let failWrite = true;
    let listFails = true;

    const creds = { api_token: 'test-token', list_id: 'list-1' };
    const run = () =>
      syncClickUpTasks(HUB_USER, undefined, {
        credentials: creds,
        fetchTasks: async (_creds, opts) => {
          if (listFails) throw new Error('ClickUp unavailable');
          const gt = Number(opts?.date_updated_gt || 0);
          if (gt && Number(oldTask.date_updated) <= gt) return [];
          return [oldTask];
        },
        fetchTask: async (_token, id) => {
          if (id !== oldTask.id) throw new ClickUpApiError(404, 'missing');
          return oldTask;
        },
        upsertOrder: async (_userId, input) => {
          if (failWrite && input.original_order_id === oldTask.id) throw new Error('upsert failed');
          written.push(input.original_order_id);
          return { id: 1, inserted: written.filter((id) => id === input.original_order_id).length === 1, system_order_no: 'CU-1' };
        },
        ensurePrep: async () => undefined,
      });

    const fetched = await run();
    expect(fetched.errors.join(' ')).toContain('ClickUp unavailable');
    expect(await getSyncState(HUB_USER, 'clickup', 'tasks')).toBeNull();
    expect(written).toEqual([]);

    listFails = false;
    const failedWrite = await run();
    expect(failedWrite.errors.join(' ')).toContain('old-task');
    expect(await getSyncState(HUB_USER, 'clickup', 'tasks')).toBeNull();
    const retryRaw = await getSyncState(HUB_USER, 'clickup', hubRetryStoreKey('tasks'));
    expect(retryRaw).toContain('old-task');

    failWrite = false;
    await db.prepare(
      `INSERT INTO integration_sync_state (user_id, provider, store_key, last_synced_at)
       VALUES (?, 'clickup', 'tasks', ?)
       ON CONFLICT (user_id, provider, store_key) DO UPDATE SET last_synced_at = EXCLUDED.last_synced_at`,
    ).run(HUB_USER, '2099-01-01T00:00:00.000Z');
    written.length = 0;
    const retried = await run();
    expect(retried.errors).toEqual([]);
    expect(written).toEqual(['old-task']);
    expect(await getSyncState(HUB_USER, 'clickup', hubRetryStoreKey('tasks'))).toBe('[]');
    const cursor = await getSyncState(HUB_USER, 'clickup', 'tasks');
    expect(cursor).toBeTruthy();
    expect(cursor).not.toBe('2099-01-01T00:00:00.000Z');

    await db.prepare('DELETE FROM integration_sync_state WHERE user_id = ?').run(HUB_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(HUB_USER);
  });

  it('does not advance Woo when a write fails, retries that order id, and does not create two orders', async () => {
    const db = (await import('./db')).default;
    const { getSyncState, upsertHubOrder } = await import('./hub-server');
    const { hubRetryStoreKey } = await import('./hub-sync-batch');
    const { ingestWooOrders, syncWooStore } = await import('./hub-sync');
    await db.prepare('DELETE FROM orders WHERE user_id = ?').run(HUB_USER);
    await db.prepare('DELETE FROM integration_sync_state WHERE user_id = ?').run(HUB_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(HUB_USER);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      HUB_USER,
      'hub-woo@example.com',
      'hash',
      'Hub Woo',
    );

    const order = (id: number) => ({
      id,
      number: String(id),
      status: 'processing',
      total: '10',
      date_created: '2026-12-01T00:00:00',
      date_modified: '2026-12-01T00:00:00',
      billing: { first_name: 'Ada', last_name: 'Lovelace' },
    });

    let failTwo = true;
    const first = await ingestWooOrders(HUB_USER, 'honour', [order(1), order(2)] as never, undefined, {
      upsertOrder: async (_userId, input) => {
        if (failTwo && input.original_order_id === '2') throw new Error('boom');
        return { id: Number(input.original_order_id), inserted: true, system_order_no: 'H' };
      },
    });
    expect(first.errors.join(' ')).toContain('Order 2');
    expect(await getSyncState(HUB_USER, 'woocommerce', 'honour')).toBeNull();
    expect(await getSyncState(HUB_USER, 'woocommerce', hubRetryStoreKey('honour'))).toContain('2');

    failTwo = false;
    const store = {
      platform: 'honour' as const,
      label: 'Honour',
      storeUrl: 'https://example.test',
      consumerKey: 'k',
      consumerSecret: 's',
    };
    const seen: number[] = [];
    const second = await syncWooStore(HUB_USER, store, undefined, {
      fetchOrders: async () => [],
      fetchOrderById: async (_store, id) => {
        seen.push(id);
        return order(id) as never;
      },
      upsertOrder: async (_userId, input) => {
        seen.push(Number(input.original_order_id));
        return { id: 2, inserted: false, system_order_no: 'H' };
      },
    });
    expect(second.errors).toEqual([]);
    expect(seen).toContain(2);
    expect(await getSyncState(HUB_USER, 'woocommerce', hubRetryStoreKey('honour'))).toBe('[]');
    expect(await getSyncState(HUB_USER, 'woocommerce', 'honour')).toBeTruthy();

    await upsertHubOrder(HUB_USER, {
      source_platform: 'honour',
      original_order_id: 'same-1',
      customer_name: 'Ada Lovelace',
      total_amount: 10,
      status: 'OPEN',
      created_at: '2026-12-01 00:00:00',
    });
    await upsertHubOrder(HUB_USER, {
      source_platform: 'honour',
      original_order_id: 'same-1',
      customer_name: 'Ada Lovelace',
      total_amount: 12,
      status: 'OPEN',
      created_at: '2026-12-01 00:00:00',
    });
    const count = (await db
      .prepare(
        'SELECT COUNT(*)::int AS n FROM orders WHERE user_id = ? AND original_order_id = ?',
      )
      .get(HUB_USER, 'same-1')) as { n: number };
    expect(Number(count.n)).toBe(1);

    await db.prepare('DELETE FROM orders WHERE user_id = ?').run(HUB_USER);
    await db.prepare('DELETE FROM integration_sync_state WHERE user_id = ?').run(HUB_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(HUB_USER);
  });
});
