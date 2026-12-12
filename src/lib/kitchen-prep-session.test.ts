import { describe, expect, it } from 'vitest';

const hasDb = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!hasDb)('completePrepSession', () => {
  it('refuses the whole session when an order is not stewing and rolls back a later failure', async () => {
    const db = (await import('./db')).default;
    const { completePrepSession } = await import('./kitchen-prep-server');
    const { resolveKitchenOwnerUserId } = await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();

    const insert = db.prepare(
      `INSERT INTO kitchen_prep_orders (
         user_id, order_code, stewing_date, order_type, capacity, status, qty_rock_sugar
       ) VALUES (?, ?, '2026-12-12', 'daily', ?, ?, ?)
       RETURNING id`,
    );
    const scheduled = (await insert.get(ownerId, `sess-sched-${Date.now()}`, '45g', 'scheduled', 1)) as { id: number };
    const stewing = (await insert.get(ownerId, `sess-stew-${Date.now()}`, '45g', 'stewing', 1)) as { id: number };

    await expect(completePrepSession(ownerId, ownerId, 'Tester', [scheduled.id, stewing.id])).rejects.toThrow(
      /Start stewing/,
    );
    const statuses = (await db
      .prepare('SELECT id, status FROM kitchen_prep_orders WHERE id IN (?, ?) ORDER BY id')
      .all(scheduled.id, stewing.id)) as { id: number; status: string }[];
    expect(statuses.map((row) => row.status)).toEqual(['scheduled', 'stewing']);

    const { createDeductionRule, deleteDeductionRule } = await import('./deduction-rules-server');
    const linked = (await db
      .prepare(
        `INSERT INTO orders (user_id, reference_number, name, status, order_type, fields_json)
         VALUES (?, 'ORD-9998201', 'Linked', 'processing', 'Nestiee 燕窩訂單', '{"order_type":"Nestiee 燕窩訂單"}')
         RETURNING id`,
      )
      .get(ownerId)) as { id: number };
    const blocker = await createDeductionRule(ownerId, {
      order_type: 'Nestiee 燕窩訂單',
      trigger: 'on_stew_complete',
      material_kind: 'raw',
      material_key: '冰糖',
      qty_basis: 'per_order',
      quantity: 100000,
      shortage_policy: 'block',
      active: true,
    });
    const before = (await db
      .prepare('SELECT COALESCE(SUM(quantity), 0)::int AS qty FROM kitchen_finished WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    const good = (await insert.get(ownerId, `sess-good-${Date.now()}`, '45g', 'stewing', 2)) as { id: number };
    const bad = (await db
      .prepare(
        `INSERT INTO kitchen_prep_orders (
           user_id, order_code, stewing_date, order_type, capacity, status, qty_rock_sugar, linked_order_id
         ) VALUES (?, ?, '2026-12-12', 'daily', '45g', 'stewing', 1, ?)
         RETURNING id`,
      )
      .get(ownerId, `sess-bad-${Date.now()}`, linked.id)) as { id: number };
    await expect(completePrepSession(ownerId, ownerId, 'Tester', [good.id, bad.id])).rejects.toThrow(/Not enough/);
    const afterStatus = (await db
      .prepare('SELECT status FROM kitchen_prep_orders WHERE id = ?')
      .get(good.id)) as { status: string };
    expect(afterStatus.status).toBe('stewing');
    const after = (await db
      .prepare('SELECT COALESCE(SUM(quantity), 0)::int AS qty FROM kitchen_finished WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    expect(Number(after.qty)).toBe(Number(before.qty));
    await deleteDeductionRule(ownerId, blocker.id);

    const pairA = (await insert.get(ownerId, `sess-a-${Date.now()}`, '45g', 'stewing', 1)) as { id: number };
    const pairB = (await insert.get(ownerId, `sess-b-${Date.now()}`, '45g', 'stewing', 1)) as { id: number };
    const rawBefore = (await db
      .prepare('SELECT COALESCE(SUM(total_stock), 0)::float AS qty FROM kitchen_raw WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    const done = await completePrepSession(ownerId, ownerId, 'Tester', [pairA.id, pairB.id]);
    expect(done.updated).toHaveLength(2);
    expect(done.updated.every((order) => order.status === 'completed')).toBe(true);
    const finishedAfter = (await db
      .prepare('SELECT COALESCE(SUM(quantity), 0)::int AS qty FROM kitchen_finished WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    const rawAfter = (await db
      .prepare('SELECT COALESCE(SUM(total_stock), 0)::float AS qty FROM kitchen_raw WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    expect(Number(finishedAfter.qty)).toBeGreaterThan(Number(before.qty));
    expect(Number(rawAfter.qty)).toBeLessThan(Number(rawBefore.qty));

    await db
      .prepare('DELETE FROM kitchen_prep_orders WHERE id IN (?, ?, ?, ?, ?, ?)')
      .run(scheduled.id, stewing.id, good.id, bad.id, pairA.id, pairB.id);
    await db.prepare('DELETE FROM orders WHERE id = ?').run(linked.id);
  });
});
