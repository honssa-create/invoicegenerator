/**
 * Category grouping for the 產品庫存 table.
 *
 * kitchen_inventory_products has no stored category, so the group is derived
 * from the product name. Shipping outer boxes are 紙箱. Anything that does
 * not match a known supply family goes to 其他. A stored category, when
 * present, wins over the name rule.
 */

export const INVENTORY_CATEGORY_OTHER = '其他';

/** Display order. 其他 is always last. */
export const INVENTORY_CATEGORY_ORDER = [
  '紙箱',
  '紗袋',
  '紙袋',
  '膠袋',
  'OPP袋',
  '封口貼',
  '燙金貼',
  '氣柱',
  '蜂巢紙',
  INVENTORY_CATEGORY_OTHER,
] as const;

export type InventoryCategory = (typeof INVENTORY_CATEGORY_ORDER)[number] | string;

const CATEGORY_RULES: Array<{ category: string; pattern: RegExp }> = [
  { category: '紗袋', pattern: /紗袋/ },
  { category: '紙袋', pattern: /紙袋/ },
  { category: 'OPP袋', pattern: /opp/i },
  { category: '膠袋', pattern: /膠袋/ },
  { category: '封口貼', pattern: /封口貼/ },
  { category: '燙金貼', pattern: /燙金貼/ },
  { category: '蜂巢紙', pattern: /蜂巢紙/ },
  { category: '氣柱', pattern: /氣柱/ },
  { category: '紙箱', pattern: /紙箱|紙盒|細箱|單套|雙套|三套/ },
];

export function normalizeInventoryCategory(value: unknown): string {
  return String(value ?? '').trim();
}

/** Derive a category from a product name. Shipping-box rows always use 紙箱. */
export function deriveInventoryProductCategory(
  name: string,
  opts?: { kind?: 'shipping_box' | 'custom'; storedCategory?: string | null },
): string {
  const stored = normalizeInventoryCategory(opts?.storedCategory);
  if (stored) return stored;
  if (opts?.kind === 'shipping_box') return '紙箱';
  const text = String(name ?? '').trim();
  if (!text) return INVENTORY_CATEGORY_OTHER;
  for (const rule of CATEGORY_RULES) {
    if (rule.pattern.test(text)) return rule.category;
  }
  return INVENTORY_CATEGORY_OTHER;
}

export function inventoryCategoryRank(category: string): number {
  if (category === INVENTORY_CATEGORY_OTHER) return INVENTORY_CATEGORY_ORDER.length;
  const index = (INVENTORY_CATEGORY_ORDER as readonly string[]).indexOf(category);
  if (index >= 0) return index;
  // Unknown stored categories sit after the known families and before 其他.
  return INVENTORY_CATEGORY_ORDER.length - 1;
}

export type InventoryCategoryGroup<T extends { category: string }> = {
  category: string;
  rows: T[];
};

export function groupInventoryRowsByCategory<T extends { category: string }>(
  rows: T[],
): InventoryCategoryGroup<T>[] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const category = normalizeInventoryCategory(row.category) || INVENTORY_CATEGORY_OTHER;
    const list = groups.get(category);
    if (list) list.push(row);
    else groups.set(category, [row]);
  }
  return Array.from(groups.entries())
    .sort(([a], [b]) => {
      const rank = inventoryCategoryRank(a) - inventoryCategoryRank(b);
      if (rank !== 0) return rank;
      return a.localeCompare(b, 'zh-Hant');
    })
    .map(([category, groupRows]) => ({ category, rows: groupRows }));
}
