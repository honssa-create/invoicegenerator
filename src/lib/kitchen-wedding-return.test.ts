import { describe, expect, it } from 'vitest';

const hasDb = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!hasDb)('wedding return stock', () => {
  it('adds wedding stew yield to 婚禮回禮 and restock yield to 成品樽', async () => {
    const db = (await import('./db')).default;
    const { completePrepProduction } = await import('./kitchen-prep-server');
    const { resolveKitchenOwnerUserId } = await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();
    const sku = '45g|osmanthus';

    await db
      .prepare(
        `INSERT INTO kitchen_finished (user_id, sku, quantity, wedding_quantity) VALUES (?, ?, 4, 1)
         ON CONFLICT (user_id, sku) DO UPDATE SET quantity = 4, wedding_quantity = 1`,
      )
      .run(ownerId, sku);

    const insert = db.prepare(
      `INSERT INTO kitchen_prep_orders (
         user_id, order_code, stewing_date, order_type, capacity, status, qty_osmanthus
       ) VALUES (?, ?, '2026-12-12', ?, '45g', 'stewing', 2)
       RETURNING id`,
    );
    const wedding = (await insert.get(ownerId, `wed-${Date.now()}`, 'wedding')) as { id: number };
    const restock = (await insert.get(ownerId, `rst-${Date.now()}`, 'restock')) as { id: number };
    const daily = (await insert.get(ownerId, `dly-${Date.now()}`, 'daily')) as { id: number };

    const weddingDone = await completePrepProduction(wedding.id, ownerId, 'Tester', {
      actual_yield: 2,
      splits: [{ flavor: 'osmanthus', qty: 2, label: '桂花', capacity: '45g' }],
    });
    expect(weddingDone?.order.status).toBe('completed');
    const afterWedding = (await db
      .prepare('SELECT quantity, wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { quantity: number; wedding_quantity: number };
    expect(Number(afterWedding.quantity)).toBe(4);
    expect(Number(afterWedding.wedding_quantity)).toBe(3);

    const restockDone = await completePrepProduction(restock.id, ownerId, 'Tester', {
      actual_yield: 2,
      splits: [{ flavor: 'osmanthus', qty: 2, label: '桂花', capacity: '45g' }],
    });
    expect(restockDone?.order.status).toBe('completed');
    const afterRestock = (await db
      .prepare('SELECT quantity, wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { quantity: number; wedding_quantity: number };
    expect(Number(afterRestock.quantity)).toBe(6);
    expect(Number(afterRestock.wedding_quantity)).toBe(3);

    const dailyDone = await completePrepProduction(daily.id, ownerId, 'Tester', {
      actual_yield: 2,
      splits: [{ flavor: 'osmanthus', qty: 2, label: '桂花', capacity: '45g' }],
    });
    expect(dailyDone?.order.status).toBe('completed');
    const afterDaily = (await db
      .prepare('SELECT quantity, wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { quantity: number; wedding_quantity: number };
    expect(Number(afterDaily.quantity)).toBe(8);
    expect(Number(afterDaily.wedding_quantity)).toBe(3);

    await db.prepare('DELETE FROM kitchen_prep_orders WHERE id IN (?, ?, ?)').run(wedding.id, restock.id, daily.id);
  });

  it('rejects manual 包裝回禮 without changing 婚禮回禮 stock', async () => {
    const db = (await import('./db')).default;
    const { makeReturnGift, resolveKitchenOwnerUserId } = await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();
    const before = (await db
      .prepare('SELECT COALESCE(SUM(wedding_quantity), 0)::int AS qty FROM kitchen_finished WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    const result = await makeReturnGift(ownerId, ownerId, { orderId: 1 });
    expect(result.error).toMatch(/停用/);
    const after = (await db
      .prepare('SELECT COALESCE(SUM(wedding_quantity), 0)::int AS qty FROM kitchen_finished WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    expect(Number(after.qty)).toBe(Number(before.qty));
  });

  it('baselines already-packed wedding orders without deducting, then deducts a later pack once', async () => {
    const db = (await import('./db')).default;
    const {
      ensureWeddingPackedGoLiveBaseline,
      tryDeductWeddingReturnOnPacked,
      tryAllocateRemainingForOrder,
      resolveKitchenOwnerUserId,
    } = await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();
    const sku = '45g|rock_sugar';

    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run('kitchen_wedding_packed_baseline_v1');
    await db
      .prepare(
        `INSERT INTO kitchen_finished (user_id, sku, quantity, wedding_quantity) VALUES (?, ?, 9, 8)
         ON CONFLICT (user_id, sku) DO UPDATE SET quantity = 9, wedding_quantity = 8`,
      )
      .run(ownerId, sku);

    const oldOrder = (await db
      .prepare(
        `INSERT INTO orders (user_id, reference_number, po_number, name, status, order_type, fields_json)
         VALUES (?, 'ORD-9998301', 'W-OLD-PACK', 'Old wedding', '包裝完成 (WINNIE - 2星期前)', '燕窩回禮燉製', ?)
         RETURNING id`,
      )
      .get(
        ownerId,
        JSON.stringify({
          order_type: '燕窩回禮燉製',
          bottle_capacity: '45g',
          qty_rock_sugar: 3,
          qty_osmanthus: 0,
          qty_red_date: 0,
        }),
      )) as { id: number };

    const baseline = await ensureWeddingPackedGoLiveBaseline();
    expect(baseline.alreadyDone).toBe(false);
    const afterBaseline = (await db
      .prepare('SELECT wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { wedding_quantity: number };
    expect(Number(afterBaseline.wedding_quantity)).toBe(8);

    const oldAgain = await tryDeductWeddingReturnOnPacked(
      ownerId,
      ownerId,
      oldOrder.id,
      '包裝完成 (WINNIE - 2星期前)',
    );
    expect(oldAgain.skipped).toBe('already-deducted');
    const secondSync = await tryDeductWeddingReturnOnPacked(
      ownerId,
      ownerId,
      oldOrder.id,
      '已封箱待寄出',
    );
    expect(secondSync.skipped).toBe('already-deducted');
    const still = (await db
      .prepare('SELECT wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { wedding_quantity: number };
    expect(Number(still.wedding_quantity)).toBe(8);

    const order = (await db
      .prepare(
        `INSERT INTO orders (user_id, reference_number, po_number, name, status, order_type, fields_json)
         VALUES (?, 'ORD-9998303', 'W-NEW-PACK', 'New wedding', '已燉製 (HING - 2.5星期前)', '燕窩回禮燉製', ?)
         RETURNING id`,
      )
      .get(
        ownerId,
        JSON.stringify({
          order_type: '燕窩回禮燉製',
          bottle_capacity: '45g',
          qty_rock_sugar: 3,
          qty_osmanthus: 0,
          qty_red_date: 0,
        }),
      )) as { id: number };

    const ship = await tryAllocateRemainingForOrder(ownerId, ownerId, order.id);
    expect(ship).toEqual({ ok: true, allocated: false });

    const first = await tryDeductWeddingReturnOnPacked(
      ownerId,
      ownerId,
      order.id,
      '包裝完成 (WINNIE - 2星期前)',
    );
    expect(first.deducted).toBe(true);
    const after = (await db
      .prepare('SELECT quantity, wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { quantity: number; wedding_quantity: number };
    expect(Number(after.quantity)).toBe(9);
    expect(Number(after.wedding_quantity)).toBe(5);

    const second = await tryDeductWeddingReturnOnPacked(
      ownerId,
      ownerId,
      order.id,
      '已封箱待寄出',
    );
    expect(second.skipped).toBe('already-deducted');
    const again = (await db
      .prepare('SELECT wedding_quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { wedding_quantity: number };
    expect(Number(again.wedding_quantity)).toBe(5);

    await db.prepare('DELETE FROM kitchen_order_fulfillments WHERE order_id IN (?, ?)').run(oldOrder.id, order.id);
    await db.prepare('DELETE FROM orders WHERE id IN (?, ?)').run(oldOrder.id, order.id);
  });

  it('does not deduct when wedding bottle quantity cannot be determined', async () => {
    const db = (await import('./db')).default;
    const { tryDeductWeddingReturnOnPacked, resolveKitchenOwnerUserId } = await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();
    const order = (await db
      .prepare(
        `INSERT INTO orders (user_id, reference_number, name, status, order_type, fields_json)
         VALUES (?, ?, 'No qty', '包裝完成 (WINNIE - 2星期前)', '燕窩回禮燉製', ?)
         RETURNING id`,
      )
      .get(
        ownerId,
        'ORD-9998302',
        JSON.stringify({ order_type: '燕窩回禮燉製' }),
      )) as { id: number };
    const { ensureWeddingPackedGoLiveBaseline } = await import('./kitchen-server');
    await ensureWeddingPackedGoLiveBaseline();
    const result = await tryDeductWeddingReturnOnPacked(
      ownerId,
      ownerId,
      order.id,
      '包裝完成 (WINNIE - 2星期前)',
    );
    expect(result.deducted).toBe(false);
    expect(['quantity-unknown', 'already-deducted']).toContain(result.skipped);
    await db.prepare('DELETE FROM orders WHERE id = ?').run(order.id);
  });
});
