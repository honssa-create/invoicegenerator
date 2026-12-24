import { describe, expect, it } from 'vitest';
import { parseDefectiveBottleLines } from './kitchen';
import {
  scheduleProductLabelForFinishedSku,
  sumDefectiveBottlesByScheduleProduct,
} from './kitchen-production-schedule';

const SKUS = ['25g|osmanthus', '45g|rock_sugar', '75g_big_belly|osmanthus', '25g|red_date'];

describe('parseDefectiveBottleLines', () => {
  it('keeps positive bottle counts and merges the same SKU', () => {
    const parsed = parseDefectiveBottleLines(
      [
        { sku: '25g|osmanthus', qty: 2 },
        { sku: '25g|osmanthus', qty: 3 },
        { sku: '45g|rock_sugar', qty: 0 },
        { sku: '', qty: 4 },
      ],
      SKUS,
    );
    expect(parsed.error).toBeUndefined();
    expect(parsed.lines).toEqual([{ sku: '25g|osmanthus', qty: 5 }]);
  });

  it('rejects a negative defective quantity', () => {
    const parsed = parseDefectiveBottleLines([{ sku: '25g|osmanthus', qty: -1 }], SKUS);
    expect(parsed.error).toBe('瑕疵品數量不可為負');
    expect(parsed.lines).toEqual([]);
  });

  it('requires at least one defective quantity', () => {
    const parsed = parseDefectiveBottleLines([{ sku: '25g|osmanthus', qty: 0 }], SKUS);
    expect(parsed.error).toBe('請至少輸入一項瑕疵品數量');
  });
});

describe('scheduleProductLabelForFinishedSku', () => {
  it('maps wedding-modal 25g–75g SKUs onto 燕窩生產排程 product labels', () => {
    expect(scheduleProductLabelForFinishedSku('25g|osmanthus')).toBe('25g 桂花');
    expect(scheduleProductLabelForFinishedSku('25g|rock_sugar')).toBe('25g 冰糖');
    expect(scheduleProductLabelForFinishedSku('45g|red_date')).toBe('45g 紅棗');
    expect(scheduleProductLabelForFinishedSku('75g_big_belly|osmanthus')).toBe('75g 桂花');
    expect(scheduleProductLabelForFinishedSku('75g|rock_sugar')).toBe('75g 冰糖');
    expect(scheduleProductLabelForFinishedSku('25g|red_date')).toBeNull();
  });

  it('sums 瑕疵品 bottles by schedule product without inventing a 25g 紅棗 row', () => {
    const totals = sumDefectiveBottlesByScheduleProduct([
      { sku: '75g_big_belly|osmanthus', qty: 2 },
      { sku: '75g|osmanthus', qty: 1 },
      { sku: '25g|red_date', qty: 4 },
      { sku: '45g|rock_sugar', qty: 3 },
    ]);
    expect(totals['75g 桂花']).toBe(3);
    expect(totals['45g 冰糖']).toBe(3);
    expect(totals['25g 桂花']).toBe(0);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!hasDb)('recordDefectiveBottles', () => {
  it('records shared 瑕疵品 totals and leaves finished stock unchanged', async () => {
    const db = (await import('./db')).default;
    const { recordDefectiveBottles, loadDefectiveBottlesByScheduleProduct, resolveKitchenOwnerUserId } =
      await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();
    const sku = '25g|osmanthus';

    await db
      .prepare(
        `INSERT INTO kitchen_finished (user_id, sku, quantity) VALUES (?, ?, 10)
         ON CONFLICT (user_id, sku) DO UPDATE SET quantity = 10`,
      )
      .run(ownerId, sku);

    const before = (await db
      .prepare('SELECT quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { quantity: number };
    const totalsBefore = await loadDefectiveBottlesByScheduleProduct(ownerId);

    const empty = await recordDefectiveBottles(ownerId, ownerId, { lines: [{ sku, qty: 0 }] });
    expect(empty.error).toMatch(/瑕疵品數量/);

    const result = await recordDefectiveBottles(ownerId, ownerId, {
      lines: [{ sku, qty: 3 }],
    });
    expect(result.error).toBeUndefined();
    const finished = result.state?.finished.find((row) => row.sku === sku);
    expect(finished?.quantity).toBe(Number(before.quantity));

    const after = (await db
      .prepare('SELECT quantity FROM kitchen_finished WHERE user_id = ? AND sku = ?')
      .get(ownerId, sku)) as { quantity: number };
    expect(Number(after.quantity)).toBe(Number(before.quantity));

    const totals = await loadDefectiveBottlesByScheduleProduct(ownerId);
    expect(totals['25g 桂花']).toBe((totalsBefore['25g 桂花'] || 0) + 3);

    const movement = (await db
      .prepare(
        `SELECT action, details_json FROM kitchen_movements
         WHERE user_id = ? AND action = 'record_defective'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(ownerId)) as { action: string; details_json: string } | undefined;
    expect(movement?.action).toBe('record_defective');
    expect(movement?.details_json).toContain('25g|osmanthus');
  });
});
