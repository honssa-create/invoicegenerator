import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OPS_TARGET_SHIP_OFFSET_DAYS } from './ops-updates';
import { WOO_SHIP_OFFSET_DAYS } from './ship-dashboards';
import {
  WOO_SHIP_12455_BACKFILL,
  WOO_SHIP_12455_BACKFILL_INSERT_SQL,
  WOO_SHIP_12455_BACKFILL_MIGRATION,
  wooShip12455BackfillEligible,
  wooShip12455DedupeKey,
  type WooShip12455BackfillOrder,
} from './woo-ship-12455-backfill';

const FIELDS = {
  due_date: '2026-12-18',
  client_delivery_date: '2026-12-18',
  ops_target_ship_date: '2026-12-19',
};

function order(partial: Partial<WooShip12455BackfillOrder> = {}): WooShip12455BackfillOrder {
  return {
    id: 1096,
    userId: 1,
    poNumber: '12455',
    originalOrderId: '12455',
    name: 'vian Ching',
    sourcePlatform: 'nestiee',
    dueDate: '2026-12-18',
    fields: { ...FIELDS },
    ...partial,
  };
}

describe('Nestiee #12455 receipt-date backfill eligibility', () => {
  it('accepts order 1096 only while the stored receipt date is still 2026-12-18', () => {
    expect(OPS_TARGET_SHIP_OFFSET_DAYS).toBe(0);
    expect(WOO_SHIP_OFFSET_DAYS).toBe(1);
    expect(wooShip12455DedupeKey()).toBe('1096:woo:改收貨日期:date:2026-12-18');
    expect(WOO_SHIP_12455_BACKFILL.headline).toBe('改收貨日期：2026-12-21 → 2026-12-18');
    expect(WOO_SHIP_12455_BACKFILL.eventDate).toBe('2026-12-14');
    expect(WOO_SHIP_12455_BACKFILL_INSERT_SQL).toContain('ON CONFLICT (user_id, dedupe_key) DO NOTHING');
    expect(WOO_SHIP_12455_BACKFILL_INSERT_SQL).not.toMatch(/update\s+orders/i);

    expect(wooShip12455BackfillEligible(order())).toBe(true);
    expect(wooShip12455BackfillEligible(order({ poNumber: '#12455', name: 'Vian Ching' }))).toBe(true);
    expect(wooShip12455BackfillEligible(order({ fields: { client_delivery_date: '2026-12-18' }, dueDate: null }))).toBe(
      true,
    );
    expect(wooShip12455BackfillEligible(null)).toBe(false);
    expect(wooShip12455BackfillEligible(order({ id: 1097 }))).toBe(false);
    expect(wooShip12455BackfillEligible(order({ sourcePlatform: 'clickup' }))).toBe(false);
    expect(wooShip12455BackfillEligible(order({ poNumber: '12456' }))).toBe(false);
    expect(wooShip12455BackfillEligible(order({ name: 'Ching' }))).toBe(false);
    expect(
      wooShip12455BackfillEligible(
        order({ fields: { due_date: '2026-12-21', ops_target_ship_date: '2026-12-18' }, dueDate: '2026-12-21' }),
      ),
    ).toBe(false);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const USER_A = 99971;
const USER_B = 99972;

describe.skipIf(!hasDb)('backfillWooShipOrder12455ReceiptDateOnce', () => {
  beforeEach(async () => {
    await cleanup();
  });

  afterEach(async () => {
    await cleanup();
  });

  async function cleanup() {
    const db = (await import('./db')).default;
    await db.prepare('DELETE FROM ops_update_events WHERE user_id IN (?, ?)').run(USER_A, USER_B);
    await db.prepare('DELETE FROM orders WHERE user_id IN (?, ?)').run(USER_A, USER_B);
    await db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(USER_A, USER_B);
    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run(WOO_SHIP_12455_BACKFILL_MIGRATION);
  }

  async function addUser(id: number) {
    const db = (await import('./db')).default;
    await db
      .prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)')
      .run(id, `woo-ship-12455-${id}@example.com`, 'hash', `User ${id}`);
  }

  async function addOrder(opts?: { fields?: Record<string, unknown>; po?: string; name?: string; platform?: string }) {
    const db = (await import('./db')).default;
    const fields = opts?.fields ?? FIELDS;
    await db
      .prepare(
        `INSERT INTO orders (
           id, user_id, name, status, source_platform, original_order_id, po_number, reference_number,
           due_date, shipping_address, fields_json
         ) VALUES (?, ?, ?, 'processing', ?, '12455', ?, 'ORD-0001093', '2026-12-18', '九龍', ?)`,
      )
      .run(
        WOO_SHIP_12455_BACKFILL.orderId,
        USER_A,
        opts?.name ?? 'vian Ching',
        opts?.platform ?? 'nestiee',
        opts?.po ?? '12455',
        JSON.stringify(fields),
      );
  }

  async function orderSnapshot() {
    const db = (await import('./db')).default;
    return db
      .prepare(
        `SELECT status, due_date, po_number, name, source_platform, fields_json
         FROM orders WHERE id = ?`,
      )
      .get(WOO_SHIP_12455_BACKFILL.orderId) as {
      status: string;
      due_date: string;
      po_number: string;
      name: string;
      source_platform: string;
      fields_json: string;
    };
  }

  it('inserts one 改收貨日期 row and does not change the order', async () => {
    const db = (await import('./db')).default;
    const { backfillWooShipOrder12455ReceiptDateOnce } = await import('./woo-ship-12455-backfill');
    await addUser(USER_A);
    await addUser(USER_B);
    await addOrder();
    const before = await orderSnapshot();

    const first = await backfillWooShipOrder12455ReceiptDateOnce();
    expect(first).toEqual({ inserted: 1, applied: true });

    const rows = (await db
      .prepare(
        `SELECT user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key, created_at
         FROM ops_update_events
         WHERE dedupe_key = ?`,
      )
      .all(wooShip12455DedupeKey())) as {
      user_id: number;
      order_id: number;
      source: string;
      tag: string;
      order_number: string;
      customer_name: string;
      event_date: string;
      headline: string;
      source_url: string;
      dedupe_key: string;
      created_at: string;
    }[];
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].user_id)).toBe(USER_A);
    expect(Number(rows[0].order_id)).toBe(1096);
    expect(rows[0]).toMatchObject({
      source: 'woo',
      tag: '改收貨日期',
      order_number: '12455',
      customer_name: 'vian Ching',
      event_date: '2026-12-14',
      headline: '改收貨日期：2026-12-21 → 2026-12-18',
      source_url: 'https://nestiee.com.hk/wp-admin/admin.php?page=wc-orders&action=edit&id=12455',
      dedupe_key: '1096:woo:改收貨日期:date:2026-12-18',
      created_at: '2026-12-14',
    });
    expect(await orderSnapshot()).toEqual(before);
    expect(JSON.parse(before.fields_json).ops_target_ship_date).toBe('2026-12-19');

    const second = await backfillWooShipOrder12455ReceiptDateOnce();
    expect(second).toEqual({ inserted: 0, applied: false });
    const count = await db
      .prepare('SELECT COUNT(*)::int AS n FROM ops_update_events WHERE dedupe_key = ?')
      .get(wooShip12455DedupeKey());
    expect(Number((count as { n: number }).n)).toBe(1);

    const other = await db.prepare('SELECT COUNT(*)::int AS n FROM orders WHERE user_id = ?').get(USER_B);
    expect(Number((other as { n: number }).n)).toBe(0);
  });

  it('keeps an existing headline on the same dedupe key', async () => {
    const db = (await import('./db')).default;
    const { backfillWooShipOrder12455ReceiptDateOnce } = await import('./woo-ship-12455-backfill');
    await addUser(USER_A);
    await addOrder();
    await db
      .prepare(
        `INSERT INTO ops_update_events (
           user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key, created_at
         ) VALUES (?, ?, 'woo', '改收貨日期', '12455', 'vian Ching', '2026-12-14', 'KEEP THIS HEADLINE', '', ?, '2026-12-14')`,
      )
      .run(USER_A, 1096, wooShip12455DedupeKey());

    const result = await backfillWooShipOrder12455ReceiptDateOnce();
    expect(result).toEqual({ inserted: 0, applied: true });
    const saved = (await db
      .prepare('SELECT headline FROM ops_update_events WHERE dedupe_key = ?')
      .get(wooShip12455DedupeKey())) as { headline: string };
    expect(saved.headline).toBe('KEEP THIS HEADLINE');
    const again = await backfillWooShipOrder12455ReceiptDateOnce();
    expect(again).toEqual({ inserted: 0, applied: false });
  });

  it('waits, without writing, until the order is the 2026-12-18 Nestiee row', async () => {
    const db = (await import('./db')).default;
    const { backfillWooShipOrder12455ReceiptDateOnce } = await import('./woo-ship-12455-backfill');
    await addUser(USER_A);
    await addOrder({
      fields: { due_date: '2026-12-21', client_delivery_date: '2026-12-21', ops_target_ship_date: '2026-12-20' },
    });

    const waiting = await backfillWooShipOrder12455ReceiptDateOnce();
    expect(waiting).toEqual({ inserted: 0, applied: false });
    const none = await db
      .prepare('SELECT COUNT(*)::int AS n FROM ops_update_events WHERE user_id = ?')
      .get(USER_A);
    expect(Number((none as { n: number }).n)).toBe(0);
    const keyEarly = await db
      .prepare('SELECT key FROM app_migrations WHERE key = ?')
      .get(WOO_SHIP_12455_BACKFILL_MIGRATION);
    expect(keyEarly).toBeUndefined();
    const still = await orderSnapshot();
    expect(JSON.parse(still.fields_json).due_date).toBe('2026-12-21');
    expect(JSON.parse(still.fields_json).ops_target_ship_date).toBe('2026-12-20');

    await db
      .prepare('UPDATE orders SET fields_json = ?, due_date = ? WHERE id = ?')
      .run(JSON.stringify(FIELDS), '2026-12-18', 1096);
    const finished = await backfillWooShipOrder12455ReceiptDateOnce();
    expect(finished).toEqual({ inserted: 1, applied: true });
  });

  it('shows the backfilled line on the woo-ship change list for that user', async () => {
    const { backfillWooShipOrder12455ReceiptDateOnce } = await import('./woo-ship-12455-backfill');
    const { loadWooShipDashboard } = await import('./ship-dashboards-server');
    await addUser(USER_A);
    await addOrder();
    await backfillWooShipOrder12455ReceiptDateOnce();

    const page = await loadWooShipDashboard(USER_A);
    const vian = page.changes.find((row) => row.orderId === 1096 && row.tag === '改收貨日期');
    expect(vian).toMatchObject({
      eventDate: '2026-12-14',
      kind: 'delivery_date',
      tag: '改收貨日期',
      orderNumber: '12455',
      customerName: 'vian Ching',
      headline: '改收貨日期：2026-12-21 → 2026-12-18',
      localUrl: '/orders/1096',
    });
    const row = page.days.flatMap((day) => day.rows).find((item) => item.orderId === 1096);
    expect(row).toMatchObject({
      orderNumber: '12455',
      name: 'vian Ching',
      receiptDate: '2026-12-18',
      shipDate: '2026-12-17',
      statusLabel: '處理中',
    });
  });
});
