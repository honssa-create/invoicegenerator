import { describe, expect, it } from 'vitest';
import { buildOrdersListAggregateSql } from './order-list-dashboard';
import { kitchenOpenOrdersSelectSql } from './kitchen-server';

describe('orders list aggregate SQL', () => {
  it('uses one materialized scan and binds the user id to the first placeholder', () => {
    const { sql, params } = buildOrdersListAggregateSql(42, { dashFocus: 'all' }, "j.fj->>'payment_amount' AS f_payment_amount", {
      limit: 50,
      offset: 0,
    });
    expect(sql).toContain('AS MATERIALIZED');
    expect(sql.match(/WITH base/g)).toHaveLength(1);
    expect((sql.match(/\?/g) || []).length).toBe(params.length);
    expect(params[0]).toBe(42);
    expect(params.at(-2)).toBe(50);
    expect(params.at(-1)).toBe(0);
    expect(sql).toContain('TRUE');
  });

  it('keeps dashboard cards wider than the urgent page filter', () => {
    const { sql } = buildOrdersListAggregateSql(
      1,
      { dashFocus: 'urgent', today: '2026-12-12' },
      'j.fj->>\'x\' AS f_x',
      { limit: 10, offset: 0 },
    );
    expect(sql).toContain('dash_total');
    expect(sql).toContain('list_total');
    expect(sql).toContain('NOT is_shipped');
  });
});

describe('kitchen open-order select', () => {
  it('projects the fields the list reads instead of the full blob', () => {
    const sql = kitchenOpenOrdersSelectSql(['nestiee_gift_qty_star']);
    expect(sql).toContain('jsonb_build_object');
    expect(sql).toContain("j.fj->'nestiee_lines'");
    expect(sql).toContain("j.fj->'bottle_capacity'");
    expect(sql).toContain("j.fj->'nestiee_gift_qty_star'");
    expect(sql).toContain("j.fj->'nestiee_gift_qty_star_manual'");
    expect(sql).not.toContain('order_type, fields_json');
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const LIST_USER = 99982;

describe.skipIf(!hasDb)('orders list counts from one query', () => {
  it('keeps dashboard totals when the page is filtered to urgent', async () => {
    const db = (await import('./db')).default;
    const { listOrdersPage } = await import('./order-server');
    const { NESTIEE_ORDER_TYPE } = await import('./orders');
    const { localDateYmd } = await import('./orders');
    await db.prepare('DELETE FROM orders WHERE user_id = ?').run(LIST_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(LIST_USER);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      LIST_USER,
      'list@example.com',
      'hash',
      'List',
    );
    const insert = db.prepare(
      `INSERT INTO orders (user_id, reference_number, name, status, order_type, due_date, fields_json)
       VALUES (?, ?, ?, ?, ?, ?, '{}')`,
    );
    await insert.run(LIST_USER, 'ORD-9998001', 'Open urgent', 'processing', NESTIEE_ORDER_TYPE, '2000-01-01');
    await insert.run(LIST_USER, 'ORD-9998002', 'Open later', 'processing', NESTIEE_ORDER_TYPE, '2099-01-01');
    await insert.run(LIST_USER, 'ORD-9998003', 'Shipped', 'shipped', NESTIEE_ORDER_TYPE, localDateYmd());

    const page = await listOrdersPage(LIST_USER, {
      includeFileListMeta: false,
      listQuery: { dashFocus: 'urgent', today: localDateYmd() },
      limit: 50,
      offset: 0,
    });
    expect(page.dashboard).toMatchObject({ total: 3, unshipped: 2, urgent: 1 });
    expect(page.total).toBe(1);
    expect(page.orders.map((order) => order.name)).toEqual(['Open urgent']);

    await db.prepare('DELETE FROM orders WHERE user_id = ?').run(LIST_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(LIST_USER);
  });
});
