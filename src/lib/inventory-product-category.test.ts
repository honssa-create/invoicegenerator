import { describe, expect, it } from 'vitest';
import {
  deriveInventoryProductCategory,
  groupInventoryRowsByCategory,
  INVENTORY_CATEGORY_OTHER,
} from './inventory-product-category';
import {
  inventorySheetAoA,
  inventoryTableRows,
  previewShippingBoxStockImport,
  type ShippingBoxStockSource,
} from './shipping-box-inventory';

const boxes: ShippingBoxStockSource[] = [
  { boxId: 'small', quantity: 19, needed: 0 },
  { boxId: 'single', quantity: 209, needed: 26 },
  { boxId: 'double', quantity: 344, needed: 2 },
  { boxId: 'triple', quantity: 38, needed: 0 },
];

describe('deriveInventoryProductCategory', () => {
  it('puts shipping boxes and carton names in 紙箱', () => {
    expect(deriveInventoryProductCategory('細箱(24x15x13cm)', { kind: 'shipping_box' })).toBe('紙箱');
    expect(deriveInventoryProductCategory('紙箱')).toBe('紙箱');
    expect(deriveInventoryProductCategory('大紙箱')).toBe('紙箱');
  });

  it('groups yarn bags together, including 蝴蝶結紗袋 and 網紗袋', () => {
    expect(deriveInventoryProductCategory('蝴蝶結紗袋')).toBe('紗袋');
    expect(deriveInventoryProductCategory('網紗袋')).toBe('紗袋');
    expect(deriveInventoryProductCategory('金色蝴蝶結紗袋')).toBe('紗袋');
  });

  it('maps the other imported supply names to their own families', () => {
    expect(deriveInventoryProductCategory('紙袋')).toBe('紙袋');
    expect(deriveInventoryProductCategory('膠袋')).toBe('膠袋');
    expect(deriveInventoryProductCategory('OPP袋')).toBe('OPP袋');
    expect(deriveInventoryProductCategory('封口貼')).toBe('封口貼');
    expect(deriveInventoryProductCategory('燙金貼')).toBe('燙金貼');
    expect(deriveInventoryProductCategory('氣柱')).toBe('氣柱');
    expect(deriveInventoryProductCategory('蜂巢紙')).toBe('蜂巢紙');
  });

  it('keeps unmatched names in 其他 and prefers a stored category', () => {
    expect(deriveInventoryProductCategory('絲帶')).toBe(INVENTORY_CATEGORY_OTHER);
    expect(deriveInventoryProductCategory('賀卡')).toBe(INVENTORY_CATEGORY_OTHER);
    expect(deriveInventoryProductCategory('網紗袋', { storedCategory: '包裝袋' })).toBe('包裝袋');
  });
});

describe('inventory category grouping', () => {
  const products = [
    { id: 1, name: '蝴蝶結紗袋', quantity: 10, needed: 0 },
    { id: 2, name: '網紗袋', quantity: 8, needed: 0 },
    { id: 3, name: '紙袋', quantity: 4, needed: 0 },
    { id: 4, name: '膠袋', quantity: 5, needed: 0 },
    { id: 5, name: 'OPP袋', quantity: 6, needed: 0 },
    { id: 6, name: '封口貼', quantity: 7, needed: 0 },
    { id: 7, name: '燙金貼', quantity: 3, needed: 0 },
    { id: 8, name: '紙箱', quantity: 12, needed: 0 },
    { id: 9, name: '氣柱', quantity: 9, needed: 0 },
    { id: 10, name: '蜂巢紙', quantity: 2, needed: 0 },
    { id: 11, name: '絲帶', quantity: 1, needed: 0 },
  ];

  it('groups the product inventory table with 紙箱 and 紗袋 as separate categories', () => {
    const rows = inventoryTableRows(boxes, products);
    const groups = groupInventoryRowsByCategory(rows);
    expect(groups.map((group) => group.category)).toEqual([
      '紙箱',
      '紗袋',
      '紙袋',
      '膠袋',
      'OPP袋',
      '封口貼',
      '燙金貼',
      '氣柱',
      '蜂巢紙',
      '其他',
    ]);
    expect(groups[0].rows.map((row) => row.label)).toEqual([
      '細箱(24x15x13cm)',
      '單套(25x25x12.5cm)',
      '雙套(25x25x25cm)',
      '三套(25x25x35cm)',
      '紙箱',
    ]);
    expect(groups.find((group) => group.category === '紗袋')?.rows.map((row) => row.label).sort((a, b) => a.localeCompare(b, 'zh-Hant'))).toEqual(
      ['蝴蝶結紗袋', '網紗袋'].sort((a, b) => a.localeCompare(b, 'zh-Hant')),
    );
    expect(groups.find((group) => group.category === '其他')?.rows.map((row) => row.label)).toEqual(['絲帶']);
  });

  it('exports the derived category without changing stock columns', () => {
    const rows = inventoryTableRows(boxes, products);
    const sheet = inventorySheetAoA(rows);
    expect(sheet[0]).toEqual([
      'Product type 產品類型',
      'Stock 庫存',
      'Need 需要',
      'Shortfall 尚欠',
      'Product id',
      'Category 類別',
    ]);
    expect(sheet.find((row) => row[0] === '網紗袋')).toEqual(['網紗袋', 8, 0, 0, 'p-2', '紗袋']);
    expect(sheet.find((row) => row[0] === '單套(25x25x12.5cm)')?.[5]).toBe('紙箱');
  });

  it('still imports a file that has no category column', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['Product type 產品類型', 'Stock 庫存', 'Need 需要', 'Shortfall 尚欠', 'Product id'],
        ['網紗袋', 8, 0, 0, 'p-2'],
        ['單套(25x25x12.5cm)', 209, 26, 0, 'single'],
      ],
      boxes,
      products,
    );
    expect(preview.error).toBeNull();
    expect(preview.changes).toEqual([]);
    expect(preview.additions).toEqual([]);
  });

  it('imports a file that includes a category column and does not treat 類別 as the product name', () => {
    const preview = previewShippingBoxStockImport(
      [
        ['Category 類別', 'Product type 產品類型', 'Stock 庫存', 'Need 需要'],
        ['紗袋', '網紗袋', 11, 0],
        ['紙箱', '紙箱', 12, 0],
      ],
      boxes,
      products,
    );
    expect(preview.error).toBeNull();
    expect(preview.changes).toEqual([
      expect.objectContaining({
        kind: 'custom',
        key: 'p-2',
        label: '網紗袋',
        fromStock: 8,
        toStock: 11,
      }),
    ]);
    expect(preview.additions).toEqual([]);
  });
});
