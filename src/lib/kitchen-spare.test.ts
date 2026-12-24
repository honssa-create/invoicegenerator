import { describe, expect, it } from 'vitest';
import { displayKitchenStockWording, parseSpareTakenLines } from './kitchen';

const SKUS = ['25g|osmanthus', '45g|rock_sugar', '75g_big_belly|osmanthus'];

describe('parseSpareTakenLines', () => {
  it('keeps positive bottle counts and merges the same SKU', () => {
    const parsed = parseSpareTakenLines(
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

  it('rejects a negative spare quantity', () => {
    const parsed = parseSpareTakenLines([{ sku: '25g|osmanthus', qty: -1 }], SKUS);
    expect(parsed.error).toBe('婚禮加單扣存貨數量不可為負');
    expect(parsed.lines).toEqual([]);
  });

  it('rejects an unknown finished-bottle SKU', () => {
    const parsed = parseSpareTakenLines([{ sku: 'not-a-sku', qty: 1 }], SKUS);
    expect(parsed.error).toBe('未知存貨：not-a-sku');
  });

  it('requires at least one spare quantity', () => {
    const parsed = parseSpareTakenLines([{ sku: '25g|osmanthus', qty: 0 }], SKUS);
    expect(parsed.error).toBe('請至少輸入一項婚禮加單扣存貨數量');
  });

  it('shows older 備品數量 history as 婚禮加單扣存貨 and 成品樽 as 存貨', () => {
    expect(displayKitchenStockWording('備品數量')).toBe('婚禮加單扣存貨');
    expect(displayKitchenStockWording('從成品樽扣除')).toBe('從存貨扣除');
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!hasDb)('recordSpareTaken', () => {
  it('deducts spare bottles from 成品樽 and leaves gift-box stock unchanged', async () => {
    const db = (await import('./db')).default;
    const { recordSpareTaken, resolveKitchenOwnerUserId } = await import('./kitchen-server');
    const ownerId = await resolveKitchenOwnerUserId();
    const sku = '25g|osmanthus';

    await db
      .prepare(
        `INSERT INTO kitchen_finished (user_id, sku, quantity) VALUES (?, ?, 10)
         ON CONFLICT (user_id, sku) DO UPDATE SET quantity = 10`,
      )
      .run(ownerId, sku);
    const giftBefore = (await db
      .prepare('SELECT COALESCE(SUM(quantity), 0)::int AS qty FROM kitchen_gift_boxes WHERE user_id = ?')
      .get(ownerId)) as { qty: number };

    const missingOrder = await recordSpareTaken(ownerId, ownerId, { lines: [{ sku, qty: 1 }] });
    expect(missingOrder.error).toMatch(/訂單號碼/);

    const short = await recordSpareTaken(ownerId, ownerId, {
      lines: [{ sku, qty: 99 }],
      orderNumber: 'W-SPARE-1',
    });
    expect(short.error).toMatch(/存貨不足/);

    const result = await recordSpareTaken(ownerId, ownerId, {
      lines: [{ sku, qty: 3 }],
      orderNumber: 'W-SPARE-1',
    });
    expect(result.error).toBeUndefined();
    const finished = result.state?.finished.find((row) => row.sku === sku);
    expect(finished?.quantity).toBe(7);

    const giftAfter = (await db
      .prepare('SELECT COALESCE(SUM(quantity), 0)::int AS qty FROM kitchen_gift_boxes WHERE user_id = ?')
      .get(ownerId)) as { qty: number };
    expect(Number(giftAfter.qty)).toBe(Number(giftBefore.qty));

    const movement = (await db
      .prepare(
        `SELECT action, details_json FROM kitchen_movements
         WHERE user_id = ? AND action = 'take_spare'
         ORDER BY id DESC LIMIT 1`,
      )
      .get(ownerId)) as { action: string; details_json: string } | undefined;
    expect(movement?.action).toBe('take_spare');
    expect(movement?.details_json).toContain('25g 桂花');
    expect(movement?.details_json).toContain('W-SPARE-1');
  });
});
