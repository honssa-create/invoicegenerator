import { describe, expect, it } from 'vitest';
import { sectionForApiPath, sectionForPagePath } from './permissions';

describe('product inventory on Stocks', () => {
  it('keeps the Stocks page and its product-inventory APIs on the stocks permission', () => {
    expect(sectionForPagePath('/stocks')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/product-inventory')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/product-inventory/import')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/product-inventory/products')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/product-inventory/adjust')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/finished-inventory')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/finished-inventory/adjust')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks/1/set-qty')).toBe('stocks');
    expect(sectionForApiPath('/api/kitchen/inventory')).toBe('kitchen');
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const STOCK_USER = 99982045;

describe.skipIf(!hasDb)('getProductInventoryTable', () => {
  async function cleanup() {
    const db = (await import('./db')).default;
    const { invalidateKitchenSeedCache } = await import('./kitchen-server');
    const { invalidateKitchenCatalogBundleCache } = await import('./kitchen-catalog-server');
    invalidateKitchenSeedCache(STOCK_USER);
    invalidateKitchenCatalogBundleCache(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_inventory_products WHERE user_id = ?').run(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_shipping_boxes WHERE user_id = ?').run(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_movements WHERE user_id = ? OR created_by = ?').run(STOCK_USER, STOCK_USER);
    await db.prepare('DELETE FROM users WHERE id = ?').run(STOCK_USER);
  }

  it('reads the same shipping-box and supply rows without changing stored quantities', async () => {
    const db = (await import('./db')).default;
    const { getProductInventoryTable } = await import('./kitchen-server');
    await cleanup();
    try {
      await db
        .prepare('INSERT INTO users (id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)')
        .run(STOCK_USER, 'product-inventory-45aa@example.com', 'hash', 'Product inventory', 'admin');
      await db
        .prepare(
          `INSERT INTO kitchen_shipping_boxes (user_id, box_id, quantity) VALUES
           (?, 'small', 19), (?, 'single', 209), (?, 'double', 344), (?, 'triple', 38)`,
        )
        .run(STOCK_USER, STOCK_USER, STOCK_USER, STOCK_USER);
      await db
        .prepare(
          'INSERT INTO kitchen_inventory_products (user_id, name, quantity, needed) VALUES (?, ?, ?, ?)',
        )
        .run(STOCK_USER, '絲帶', 12, 4);

      const table = await getProductInventoryTable(STOCK_USER);
      expect(table.shippingBoxes.map((box) => box.boxId)).toEqual(['small', 'single', 'double', 'triple']);
      expect(table.shippingBoxes.find((box) => box.boxId === 'single')?.quantity).toBe(209);
      expect(table.shippingBoxes.find((box) => box.boxId === 'double')?.quantity).toBe(344);
      expect(table.inventoryProducts).toEqual([
        expect.objectContaining({ name: '絲帶', quantity: 12, needed: 4 }),
      ]);

      const boxes = (await db
        .prepare('SELECT box_id, quantity FROM kitchen_shipping_boxes WHERE user_id = ? ORDER BY box_id')
        .all(STOCK_USER)) as { box_id: string; quantity: number }[];
      expect(Object.fromEntries(boxes.map((row) => [row.box_id, Number(row.quantity)]))).toMatchObject({
        small: 19,
        single: 209,
        double: 344,
        triple: 38,
      });
      const products = (await db
        .prepare('SELECT name, quantity, needed FROM kitchen_inventory_products WHERE user_id = ?')
        .all(STOCK_USER)) as { name: string; quantity: number; needed: number }[];
      expect(products).toEqual([{ name: '絲帶', quantity: 12, needed: 4 }]);
    } finally {
      await cleanup();
    }
  });
});
