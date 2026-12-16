import { describe, expect, it } from 'vitest';
import {
  parseShippingBoxStockUpdates,
  previewShippingBoxStockImport,
  shippingBoxInventoryRows,
  shippingBoxSheetAoA,
  shippingBoxShortfall,
  type ShippingBoxStockSource,
} from './shipping-box-inventory';

const current: ShippingBoxStockSource[] = [
  { boxId: 'small', quantity: 19, needed: 0 },
  { boxId: 'single', quantity: 209, needed: 26 },
  { boxId: 'double', quantity: 344, needed: 2 },
  { boxId: 'triple', quantity: 38, needed: 0 },
];

describe('shippingBoxShortfall', () => {
  it('is max(need - stock, 0)', () => {
    expect(shippingBoxShortfall(209, 26)).toBe(0);
    expect(shippingBoxShortfall(26, 26)).toBe(0);
    expect(shippingBoxShortfall(10, 26)).toBe(16);
    expect(shippingBoxShortfall(0, 0)).toBe(0);
    expect(shippingBoxShortfall(-3, 2)).toBe(5);
  });
});

describe('shippingBoxInventoryRows', () => {
  it('always lists the four outer boxes and computes shortfall from current need', () => {
    const rows = shippingBoxInventoryRows([
      { boxId: 'single', quantity: 209, needed: 26 },
      { boxId: 'double', quantity: 1, needed: 2 },
    ]);
    expect(rows.map((row) => row.boxId)).toEqual(['small', 'single', 'double', 'triple']);
    expect(rows.find((row) => row.boxId === 'single')).toMatchObject({
      label: '單套(25x25x12.5cm)',
      stock: 209,
      needed: 26,
      shortfall: 0,
    });
    expect(rows.find((row) => row.boxId === 'double')?.shortfall).toBe(1);
    expect(rows.find((row) => row.boxId === 'small')).toMatchObject({ stock: 0, needed: 0, shortfall: 0 });
  });
});

describe('previewShippingBoxStockImport', () => {
  it('reads the screenshot table, including a multiplication sign in the size', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['Box type 箱型', 'Stock 庫存', 'Need 需要', 'Shortfall 尚欠'],
        ['細箱(24x15×13cm)', 19, 0, 0],
        ['單套(25x25×12.5cm)', 200, 26, 0],
        ['雙套(25x25×25cm)', 344, 2, 0],
        ['三套(25x25×35cm)', 38, 0, 0],
      ],
      current,
    );
    expect(preview.error).toBeNull();
    expect(preview.changes).toEqual([
      expect.objectContaining({
        kind: 'shipping_box',
        key: 'single',
        fromStock: 209,
        toStock: 200,
        toNeed: 26,
        shortfallAfter: 0,
      }),
    ]);
    expect(preview.additions).toEqual([]);
    expect(preview.unchanged.map((row) => [row.key, row.reason])).toEqual([
      ['small', 'same_stock'],
      ['double', 'same_stock'],
      ['triple', 'same_stock'],
    ]);
    expect(preview.warnings).toEqual(expect.arrayContaining(['need_ignored', 'shortfall_ignored']));
  });

  it('does not delete or zero a box that is absent or has a blank stock cell', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['箱型', '庫存'],
        ['單套', 50],
        ['三套', ''],
        ['不存在的箱', 9],
      ],
      current,
    );
    expect(preview.changes.map((row) => row.key)).toEqual(['single']);
    expect(preview.unchanged.find((row) => row.key === 'small')?.reason).toBe('not_in_file');
    expect(preview.unchanged.find((row) => row.key === 'double')?.reason).toBe('not_in_file');
    expect(preview.unchanged.find((row) => row.key === 'small')?.stock).toBe(19);
    expect(preview.skipped).toEqual([
      expect.objectContaining({ label: '三套(25x25x35cm)', reason: 'blank_stock' }),
    ]);
    expect(preview.additions).toEqual([
      { name: '不存在的箱', stock: 9, needed: 0, shortfall: 0 },
    ]);
    expect(preview.unchanged.find((row) => row.key === 'triple')?.reason).toBe('not_in_file');
  });

  it('ignores a 上限 column and keeps shortfall calculated from current need', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['產品類型', '庫存', '需要', '上限'],
        ['細箱', 10, 99, 5],
      ],
      current,
    );
    expect(preview.ignoredCapColumn).toBe(true);
    expect(preview.warnings).toContain('cap_ignored');
    expect(preview.changes).toEqual([
      expect.objectContaining({
        key: 'small',
        fromStock: 19,
        toStock: 10,
        toNeed: 0,
        shortfallAfter: 0,
      }),
    ]);
    expect(preview.additions).toEqual([]);
  });

  it('refuses a header row that has no stock column', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['箱型', '需要', '尚欠'],
        ['單套', 1, 1],
      ],
      current,
    );
    expect(preview.error).toBe('missing_columns');
    expect(preview.changes).toEqual([]);
    expect(preview.unchanged.every((row) => row.reason === 'not_in_file')).toBe(true);
  });

  it('skips negative stock and uses the later value when a box is repeated', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['small', -1],
        ['single', '1,000'],
        ['single', 12],
      ],
      current,
    );
    expect(preview.skipped).toEqual([
      expect.objectContaining({ rowNumber: 1, reason: 'invalid_stock' }),
    ]);
    expect(preview.duplicateRows).toEqual([3]);
    expect(preview.changes).toEqual([
      expect.objectContaining({ key: 'single', toStock: 12, shortfallAfter: 14 }),
    ]);
  });

  it('round-trips an export without proposing changes', () => {
    const rows = shippingBoxInventoryRows(current);
    const preview = previewShippingBoxStockImport(shippingBoxSheetAoA(rows), current);
    expect(preview.error).toBeNull();
    expect(preview.changes).toEqual([]);
    expect(preview.unchanged.every((row) => row.reason === 'same_stock')).toBe(true);
  });

  it('matches box id from the export column', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['Box id', 'Stock 庫存'],
        ['double', 300],
      ],
      current,
    );
    expect(preview.changes).toEqual([
      expect.objectContaining({ key: 'double', fromStock: 344, toStock: 300, toNeed: 2, shortfallAfter: 0 }),
    ]);
  });

  it('adds an unknown product and can set its need, without removing products missing from the file', () => {
    const products = [{ id: 7, name: '絲帶', quantity: 12, needed: 4 }];
    const preview = previewShippingBoxStockImport(
      [
        ['產品類型', '庫存', '需要'],
        ['賀卡', 30, 10],
        ['絲帶', 8, 4],
      ],
      current,
      products,
    );
    expect(preview.additions).toEqual([
      { name: '賀卡', stock: 30, needed: 10, shortfall: 0 },
    ]);
    expect(preview.changes).toEqual([
      expect.objectContaining({
        kind: 'custom',
        key: 'p-7',
        label: '絲帶',
        fromStock: 12,
        toStock: 8,
        fromNeed: 4,
        toNeed: 4,
        shortfallAfter: 0,
      }),
    ]);
    expect(preview.unchanged.filter((row) => row.reason === 'not_in_file').map((row) => row.key)).toEqual([
      'small',
      'single',
      'double',
      'triple',
    ]);
    expect(preview.warnings).not.toContain('need_ignored');
  });

  it('does not turn a shipping-box name into a new product', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['產品類型', '庫存', '需要'],
        ['細箱', 21, 5],
      ],
      current,
    );
    expect(preview.additions).toEqual([]);
    expect(preview.changes).toEqual([
      expect.objectContaining({ kind: 'shipping_box', key: 'small', toStock: 21, toNeed: 0 }),
    ]);
    expect(preview.warnings).toContain('need_ignored');
  });
});

describe('parseShippingBoxStockUpdates', () => {
  it('accepts a subset of known boxes', () => {
    expect(parseShippingBoxStockUpdates([{ boxId: 'single', quantity: 12 }])).toEqual({
      ok: true,
      updates: [{ boxId: 'single', quantity: 12 }],
    });
  });

  it('rejects unknown ids, duplicates, blanks, and negatives before any write', () => {
    expect(parseShippingBoxStockUpdates([])).toMatchObject({ ok: false });
    expect(parseShippingBoxStockUpdates([{ boxId: 'custom', quantity: 1 }])).toMatchObject({ ok: false });
    expect(
      parseShippingBoxStockUpdates([
        { boxId: 'single', quantity: 1 },
        { boxId: 'single', quantity: 2 },
      ]),
    ).toMatchObject({ ok: false });
    expect(parseShippingBoxStockUpdates([{ boxId: 'single', quantity: -1 }])).toMatchObject({ ok: false });
    expect(parseShippingBoxStockUpdates([{ boxId: 'single', quantity: '' }])).toMatchObject({ ok: false });
    expect(parseShippingBoxStockUpdates([{ boxId: 'triple', quantity: 0 }])).toEqual({
      ok: true,
      updates: [{ boxId: 'triple', quantity: 0 }],
    });
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const STOCK_USER = 99982044;

describe.skipIf(!hasDb)('adjustShippingBoxStocks', () => {
  async function cleanup() {
    const db = (await import('./db')).default;
    const { invalidateKitchenSeedCache } = await import('./kitchen-server');
    const { invalidateKitchenCatalogBundleCache } = await import('./kitchen-catalog-server');
    invalidateKitchenSeedCache(STOCK_USER);
    invalidateKitchenCatalogBundleCache(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_movements WHERE user_id = ? OR created_by = ?').run(STOCK_USER, STOCK_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(STOCK_USER);
  }

  it('updates only listed shipping boxes and leaves every other row in place', async () => {
    const db = (await import('./db')).default;
    const { adjustShippingBoxStocks } = await import('./kitchen-server');
    await cleanup();
    try {
      await db
        .prepare('INSERT INTO users (id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)')
        .run(STOCK_USER, 'shipping-boxes-44aa@example.com', 'hash', 'Shipping boxes', 'admin');
      await db
        .prepare(
          `INSERT INTO kitchen_shipping_boxes (user_id, box_id, quantity) VALUES
           (?, 'small', 19), (?, 'single', 209), (?, 'double', 344), (?, 'triple', 38), (?, 'custom-legacy', 7)`,
        )
        .run(STOCK_USER, STOCK_USER, STOCK_USER, STOCK_USER, STOCK_USER);

      const denied = await adjustShippingBoxStocks(STOCK_USER, STOCK_USER, false, [
        { boxId: 'single', quantity: 1 },
      ]);
      expect(denied.error).toBeTruthy();

      const rejected = await adjustShippingBoxStocks(STOCK_USER, STOCK_USER, true, [
        { boxId: 'single', quantity: 1 },
        { boxId: 'nope', quantity: 2 },
      ]);
      expect(rejected.error).toMatch(/Unknown shipping box/);

      const result = await adjustShippingBoxStocks(STOCK_USER, STOCK_USER, true, [
        { boxId: 'single', quantity: 200 },
      ]);
      expect(result.error).toBeUndefined();
      expect(result.applied).toEqual([{ boxId: 'single', from: 209, to: 200 }]);

      const rows = (await db
        .prepare('SELECT box_id, quantity FROM kitchen_shipping_boxes WHERE user_id = ? ORDER BY box_id')
        .all(STOCK_USER)) as { box_id: string; quantity: number }[];
      const qty = Object.fromEntries(rows.map((row) => [row.box_id, Number(row.quantity)]));
      expect(qty).toMatchObject({
        small: 19,
        single: 200,
        double: 344,
        triple: 38,
        'custom-legacy': 7,
      });
      expect(result.state?.shippingBoxes.find((box) => box.boxId === 'single')?.quantity).toBe(200);
      expect(result.state?.shippingBoxes.find((box) => box.boxId === 'double')?.quantity).toBe(344);
      expect(result.state?.shippingBoxes).toHaveLength(4);

      const { applyInventoryProductImport } = await import('./kitchen-server');
      await db
        .prepare(
          'INSERT INTO kitchen_inventory_products (user_id, name, quantity, needed) VALUES (?, ?, ?, ?)',
        )
        .run(STOCK_USER, '絲帶', 12, 4);
      const imported = await applyInventoryProductImport(STOCK_USER, STOCK_USER, true, {
        shippingUpdates: [],
        productUpdates: [],
        productCreates: [{ name: '賀卡', quantity: 30, needed: 10 }],
      });
      expect(imported.error).toBeUndefined();
      const products = (await db
        .prepare('SELECT name, quantity, needed FROM kitchen_inventory_products WHERE user_id = ? ORDER BY name')
        .all(STOCK_USER)) as { name: string; quantity: number; needed: number }[];
      expect(products).toHaveLength(2);
      expect(products).toEqual(
        expect.arrayContaining([
          { name: '絲帶', quantity: 12, needed: 4 },
          { name: '賀卡', quantity: 30, needed: 10 },
        ]),
      );
      const boxesAfter = (await db
        .prepare('SELECT box_id, quantity FROM kitchen_shipping_boxes WHERE user_id = ? AND box_id = ?')
        .get(STOCK_USER, 'triple')) as { quantity: number };
      expect(Number(boxesAfter.quantity)).toBe(38);
    } finally {
      await cleanup();
    }
  });
});
