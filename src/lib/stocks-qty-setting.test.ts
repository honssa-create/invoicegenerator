import { describe, expect, it } from 'vitest';
import { sessionCanWriteSection } from './permissions';

describe('stocks quantity write access', () => {
  it('lets admin and operator write Stocks, and blocks accountant and read-only stocks', () => {
    expect(sessionCanWriteSection('admin', [], 'stocks')).toBe(true);
    expect(
      sessionCanWriteSection('operator', ['stocks', 'kitchen'], 'stocks', []),
    ).toBe(true);
    expect(sessionCanWriteSection('accountant', ['dashboard'], 'stocks', [])).toBe(false);
    expect(
      sessionCanWriteSection('operator', ['stocks'], 'stocks', ['stocks']),
    ).toBe(false);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const STOCK_USER = 99982046;
const ACTOR_USER = 99982047;

describe.skipIf(!hasDb)('set absolute stocks quantities', () => {
  async function cleanup() {
    const db = (await import('./db')).default;
    const { invalidateKitchenSeedCache } = await import('./kitchen-server');
    const { invalidateKitchenCatalogBundleCache } = await import('./kitchen-catalog-server');
    invalidateKitchenSeedCache(STOCK_USER);
    invalidateKitchenCatalogBundleCache(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_inventory_products WHERE user_id = ?').run(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_shipping_boxes WHERE user_id = ?').run(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_finished WHERE user_id = ?').run(STOCK_USER);
    await db.prepare('DELETE FROM kitchen_movements WHERE user_id = ? OR created_by IN (?, ?)').run(
      STOCK_USER,
      STOCK_USER,
      ACTOR_USER,
    );
    await db.prepare('DELETE FROM stock_items WHERE user_id = ?').run(STOCK_USER);
    await db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(STOCK_USER, ACTOR_USER);
  }

  it('sets shipping-box, custom product, daily bottles, wedding bottles, and stock-item qty', async () => {
    const db = (await import('./db')).default;
    const {
      adjustStock,
      setInventoryProductQuantity,
      getKitchenStockSnapshot,
      getProductInventoryTable,
    } = await import('./kitchen-server');
    const { createStockItem, setStockItemQty } = await import('./stocks-server');

    await cleanup();
    try {
      await db
        .prepare('INSERT INTO users (id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)')
        .run(STOCK_USER, 'stocks-qty-owner@example.com', 'hash', 'Owner', 'admin');
      await db
        .prepare('INSERT INTO users (id, email, password_hash, name, role) VALUES (?, ?, ?, ?, ?)')
        .run(ACTOR_USER, 'stocks-qty-operator@example.com', 'hash', 'Hing Lam', 'operator');

      await db
        .prepare(
          `INSERT INTO kitchen_shipping_boxes (user_id, box_id, quantity) VALUES (?, 'single', 10)`,
        )
        .run(STOCK_USER);
      await db
        .prepare(
          'INSERT INTO kitchen_inventory_products (user_id, name, quantity, needed) VALUES (?, ?, ?, ?)',
        )
        .run(STOCK_USER, '紗袋', 8, 2);
      const product = (await db
        .prepare('SELECT id FROM kitchen_inventory_products WHERE user_id = ? AND name = ?')
        .get(STOCK_USER, '紗袋')) as { id: number };

      const denied = await adjustStock(STOCK_USER, ACTOR_USER, false, {
        kind: 'shipping_box',
        key: 'single',
        quantity: 99,
      });
      expect(denied.error).toBeTruthy();

      const box = await adjustStock(STOCK_USER, ACTOR_USER, true, {
        kind: 'shipping_box',
        key: 'single',
        quantity: 21,
      });
      expect(box.error).toBeUndefined();

      const custom = await setInventoryProductQuantity(STOCK_USER, ACTOR_USER, true, {
        id: product.id,
        quantity: 15,
      });
      expect(custom.error).toBeUndefined();

      const sku = '45g|osmanthus';
      await db
        .prepare(
          `INSERT INTO kitchen_finished (user_id, sku, quantity, wedding_quantity) VALUES (?, ?, 4, 1)
           ON CONFLICT (user_id, sku) DO UPDATE SET quantity = 4, wedding_quantity = 1`,
        )
        .run(STOCK_USER, sku);

      const daily = await adjustStock(STOCK_USER, ACTOR_USER, true, {
        kind: 'finished',
        key: sku,
        quantity: 12,
      });
      expect(daily.error).toBeUndefined();
      const wedding = await adjustStock(STOCK_USER, ACTOR_USER, true, {
        kind: 'wedding_finished',
        key: sku,
        quantity: 7,
      });
      expect(wedding.error).toBeUndefined();

      const created = await createStockItem(STOCK_USER, {
        category: '包裝',
        name: '測試紙箱',
        current_qty: 3,
        safety_qty: 1,
      });
      expect(created.item?.id).toBeTruthy();
      const setItem = await setStockItemQty(STOCK_USER, created.item!.id, 18);
      expect(setItem.item?.current_qty).toBe(18);

      const table = await getProductInventoryTable(STOCK_USER);
      expect(table.shippingBoxes.find((row) => row.boxId === 'single')?.quantity).toBe(21);
      expect(table.inventoryProducts.find((row) => row.name === '紗袋')?.quantity).toBe(15);

      const snapshot = await getKitchenStockSnapshot(STOCK_USER);
      const finished = snapshot.finished.find((row) => row.sku === sku);
      expect(finished?.quantity).toBe(12);
      expect(finished?.weddingQuantity).toBe(7);

      const movement = (await db
        .prepare(
          `SELECT created_by, details_json FROM kitchen_movements
           WHERE user_id = ? AND action = 'adjust_stock'
           ORDER BY id DESC LIMIT 1`,
        )
        .get(STOCK_USER)) as { created_by: number; details_json: string };
      expect(Number(movement.created_by)).toBe(ACTOR_USER);
      expect(movement.details_json).toContain('回禮庫存');
    } finally {
      await cleanup();
    }
  });
});
