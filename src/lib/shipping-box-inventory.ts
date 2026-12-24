/**
 * Product inventory table (產品庫存) shown on Stocks and Stock Planning.
 *
 * Rows are the four shipping outer boxes plus any other product the kitchen adds.
 * Shipping-box Need comes from processing Nestiee orders and is not overwritten.
 * Other products have no order-demand formula, so their Need is a stored number
 * (0 when a file leaves it blank). Shortfall is never stored:
 * shortfall = max(need − stock, 0).
 * Rows missing from a file are left unchanged (never deleted).
 * A column named 上限 is ignored; it is not a stored maximum.
 */

import {
  NESTIEE_SHIPPING_BOX_SLOTS,
  shippingBoxDisplayLabel,
  type NestieeShippingBoxId,
} from './nestiee-order-demand';
import {
  deriveInventoryProductCategory,
  inventoryCategoryRank,
} from './inventory-product-category';

export type ShippingBoxStockSource = {
  boxId: string;
  quantity: number;
  needed: number;
  label?: string;
};

export type ShippingBoxTableRow = {
  boxId: NestieeShippingBoxId;
  label: string;
  stock: number;
  needed: number;
  shortfall: number;
};

export type ShippingBoxStockUpdate = {
  boxId: NestieeShippingBoxId;
  quantity: number;
};

export type CustomInventoryProduct = {
  id: number;
  name: string;
  quantity: number;
  needed: number;
  /** Optional stored category. Empty values are derived from the product name. */
  category?: string | null;
};

export type InventoryImportSkipReason = 'blank_stock' | 'invalid_stock' | 'invalid_need' | 'invalid_name';

export type InventoryImportChange = {
  kind: 'shipping_box' | 'custom';
  key: string;
  label: string;
  fromStock: number;
  toStock: number;
  fromNeed: number;
  toNeed: number;
  shortfallAfter: number;
};

export type InventoryImportAddition = {
  name: string;
  stock: number;
  needed: number;
  shortfall: number;
};

export type ShippingBoxImportPreview = {
  error: 'missing_columns' | null;
  /** True when a header cell is 上限. That column is not applied. */
  ignoredCapColumn: boolean;
  changes: InventoryImportChange[];
  additions: InventoryImportAddition[];
  unchanged: Array<{
    key: string;
    label: string;
    stock: number;
    needed: number;
    shortfall: number;
    reason: 'not_in_file' | 'same_stock';
  }>;
  skipped: Array<{
    rowNumber: number;
    label: string;
    reason: InventoryImportSkipReason;
  }>;
  /** Spreadsheet rows (1-based) that repeat a box. The later stock is used. */
  duplicateRows: number[];
  warnings: Array<'need_ignored' | 'shortfall_ignored' | 'cap_ignored'>;
};

export const SHIPPING_BOX_EXPORT_HEADERS = [
  'Product type 產品類型',
  'Stock 庫存',
  'Need 需要',
  'Shortfall 尚欠',
  'Product id',
] as const;

const HEADER_ALIASES: Record<'id' | 'type' | 'stock' | 'need' | 'shortfall' | 'category', string[]> = {
  shortfall: ['shortfall', '尚欠'],
  stock: ['stock', '庫存', 'quantity', 'qty', '數量'],
  need: ['need', '需要'],
  id: ['productid', 'boxid', '產品id', '箱型id', '箱id'],
  type: ['producttype', 'boxtype', '產品類型', '箱型', 'product', '產品', '類型'],
  category: ['category', '類別', '分類'],
};

export const INVENTORY_EXPORT_HEADERS = [
  ...SHIPPING_BOX_EXPORT_HEADERS,
  'Category 類別',
] as const;

const MAX_PRODUCT_NAME = 80;

type HeaderKind = keyof typeof HEADER_ALIASES;

export function shippingBoxShortfall(stock: number, need: number): number {
  const have = Number.isFinite(stock) ? stock : 0;
  const required = Number.isFinite(need) ? need : 0;
  return Math.max(0, required - have);
}

export function shippingBoxInventoryRows(boxes: ShippingBoxStockSource[]): ShippingBoxTableRow[] {
  const byId = new Map(boxes.map((box) => [box.boxId, box]));
  return NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => {
    const row = byId.get(slot.id);
    const stock = Number(row?.quantity) || 0;
    const needed = Number(row?.needed) || 0;
    return {
      boxId: slot.id,
      label: shippingBoxDisplayLabel(slot),
      stock,
      needed,
      shortfall: shippingBoxShortfall(stock, needed),
    };
  });
}

export function shippingBoxSheetAoA(rows: ShippingBoxTableRow[]): (string | number)[][] {
  return [
    [...SHIPPING_BOX_EXPORT_HEADERS],
    ...rows.map((row) => [row.label, row.stock, row.needed, row.shortfall, row.boxId]),
  ];
}

export type InventoryTableRow = {
  kind: 'shipping_box' | 'custom';
  key: string;
  label: string;
  stock: number;
  needed: number;
  shortfall: number;
  needSource: 'orders' | 'manual';
  category: string;
};

function customInventoryRows(products: CustomInventoryProduct[]): InventoryTableRow[] {
  return [...products]
    .sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant'))
    .map((product) => ({
      kind: 'custom' as const,
      key: `p-${product.id}`,
      label: product.name,
      stock: product.quantity,
      needed: product.needed,
      shortfall: shippingBoxShortfall(product.quantity, product.needed),
      needSource: 'manual' as const,
      category: deriveInventoryProductCategory(product.name, {
        kind: 'custom',
        storedCategory: product.category,
      }),
    }));
}

export function inventoryTableRows(
  boxes: ShippingBoxStockSource[],
  products: CustomInventoryProduct[],
): InventoryTableRow[] {
  const shipping = shippingBoxInventoryRows(boxes).map((row) => ({
    kind: 'shipping_box' as const,
    key: row.boxId,
    label: row.label,
    stock: row.stock,
    needed: row.needed,
    shortfall: row.shortfall,
    needSource: 'orders' as const,
    category: deriveInventoryProductCategory(row.label, { kind: 'shipping_box' }),
  }));
  return [...shipping, ...customInventoryRows(products)].sort((a, b) => {
    const rank = inventoryCategoryRank(a.category) - inventoryCategoryRank(b.category);
    if (rank !== 0) return rank;
    return a.category.localeCompare(b.category, 'zh-Hant');
  });
}

export function inventorySheetAoA(rows: InventoryTableRow[]): (string | number)[][] {
  return [
    [...INVENTORY_EXPORT_HEADERS],
    ...rows.map((row) => [row.label, row.stock, row.needed, row.shortfall, row.key, row.category]),
  ];
}

export function normalizeShippingBoxToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[×✕✖＊*]/g, 'x')
    .replace(/\s+/g, '')
    .replace(/[()（）[\]【】,，]/g, '');
}

function cellText(value: unknown): string {
  if (value == null) return '';
  return String(value).trim();
}

function classifyHeaderCell(value: unknown): HeaderKind | 'cap' | null {
  const token = normalizeShippingBoxToken(cellText(value));
  if (!token) return null;
  if (token === '上限' || token.startsWith('上限')) return 'cap';
  for (const kind of ['shortfall', 'stock', 'need', 'id', 'category', 'type'] as const) {
    if (HEADER_ALIASES[kind].some((alias) => token === alias || token.startsWith(alias))) {
      return kind;
    }
  }
  if (token === 'id') return 'id';
  if (token === 'type') return 'type';
  return null;
}

function matchShippingBox(idText: string, typeText: string): NestieeShippingBoxId | null {
  const idNorm = normalizeShippingBoxToken(idText);
  if (idNorm) {
    const byId = NESTIEE_SHIPPING_BOX_SLOTS.find((slot) => slot.id === idNorm);
    if (byId) return byId.id;
  }
  const typeNorm = normalizeShippingBoxToken(typeText);
  if (!typeNorm) return null;
  for (const slot of NESTIEE_SHIPPING_BOX_SLOTS) {
    const label = normalizeShippingBoxToken(slot.label);
    const size = normalizeShippingBoxToken(slot.size);
    const display = normalizeShippingBoxToken(shippingBoxDisplayLabel(slot));
    if (
      typeNorm === slot.id ||
      typeNorm === label ||
      typeNorm === display ||
      typeNorm === `${label}${size}` ||
      typeNorm === size
    ) {
      return slot.id;
    }
  }
  return null;
}

function parseStockCell(
  value: unknown,
): { status: 'blank' } | { status: 'ok'; qty: number } | { status: 'bad' } {
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0 || !Number.isSafeInteger(value)) {
      return { status: 'bad' };
    }
    return { status: 'ok', qty: value };
  }
  const text = cellText(value).replace(/,/g, '').replace(/\s/g, '');
  if (!text) return { status: 'blank' };
  if (!/^\d+(\.0+)?$/.test(text)) return { status: 'bad' };
  const qty = Number(text);
  if (!Number.isSafeInteger(qty) || qty < 0) return { status: 'bad' };
  return { status: 'ok', qty };
}

function rowIsEmpty(row: unknown[]): boolean {
  return row.every((cell) => cellText(cell) === '');
}

function emptyPreview(partial: Partial<ShippingBoxImportPreview> = {}): ShippingBoxImportPreview {
  return {
    error: null,
    ignoredCapColumn: false,
    changes: [],
    additions: [],
    unchanged: [],
    skipped: [],
    duplicateRows: [],
    warnings: [],
    ...partial,
  };
}

function matchCustomProduct(
  idText: string,
  typeText: string,
  products: CustomInventoryProduct[],
): CustomInventoryProduct | null {
  const idNorm = normalizeShippingBoxToken(idText);
  const idMatch = /^p-(\d+)$/.exec(idNorm);
  if (idMatch) {
    const found = products.find((product) => product.id === Number(idMatch[1]));
    if (found) return found;
  }
  const typeNorm = normalizeShippingBoxToken(typeText);
  if (!typeNorm) return null;
  return products.find((product) => normalizeShippingBoxToken(product.name) === typeNorm) || null;
}

export function normalizeInventoryProductName(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

export function previewShippingBoxStockImport(
  matrix: unknown[][],
  current: ShippingBoxStockSource[],
  products: CustomInventoryProduct[] = [],
): ShippingBoxImportPreview {
  const shippingRows = shippingBoxInventoryRows(current);
  const customRows = customInventoryRows(products);
  const shippingById = new Map(shippingRows.map((row) => [row.boxId, row]));
  const data = (matrix || []).filter((row) => Array.isArray(row));
  const first = data[0] || [];
  const headerKinds = new Map<HeaderKind | 'cap', number>();
  first.forEach((cell, index) => {
    const kind = classifyHeaderCell(cell);
    if (kind && !headerKinds.has(kind)) headerKinds.set(kind, index);
  });
  const ignoredCapColumn = headerKinds.has('cap');
  const hasIdentity = headerKinds.has('type') || headerKinds.has('id');
  const hasStock = headerKinds.has('stock');
  const headerLike = headerKinds.size > 0;
  const unchangedNow = (): ShippingBoxImportPreview['unchanged'] => [
    ...shippingRows.map((row) => ({
      key: row.boxId,
      label: row.label,
      stock: row.stock,
      needed: row.needed,
      shortfall: row.shortfall,
      reason: 'not_in_file' as const,
    })),
    ...customRows.map((row) => ({
      key: row.key,
      label: row.label,
      stock: row.stock,
      needed: row.needed,
      shortfall: row.shortfall,
      reason: 'not_in_file' as const,
    })),
  ];

  if (headerLike && (!hasIdentity || !hasStock)) {
    return emptyPreview({
      error: 'missing_columns',
      ignoredCapColumn,
      unchanged: unchangedNow(),
      warnings: ignoredCapColumn ? ['cap_ignored'] : [],
    });
  }

  const useHeader = headerLike && hasIdentity && hasStock;
  const body = useHeader ? data.slice(1) : data;
  const col = (kind: HeaderKind, fallback: number): number =>
    useHeader ? (headerKinds.get(kind) ?? -1) : fallback;
  const typeCol = col('type', 0);
  const stockCol = col('stock', 1);
  const needCol = col('need', useHeader ? -1 : 2);
  const idCol = col('id', -1);

  const warnings = new Set<ShippingBoxImportPreview['warnings'][number]>();
  if (ignoredCapColumn) warnings.add('cap_ignored');
  if (useHeader && headerKinds.has('shortfall')) warnings.add('shortfall_ignored');

  const pendingBoxes = new Map<NestieeShippingBoxId, number>();
  const pendingProducts = new Map<number, { stock: number; needed: number }>();
  const pendingCreates = new Map<string, InventoryImportAddition>();
  const skipped: ShippingBoxImportPreview['skipped'] = [];
  const duplicateRows: number[] = [];

  body.forEach((row, index) => {
    const rowNumber = (useHeader ? 2 : 1) + index;
    if (rowIsEmpty(row)) return;
    const typeText = typeCol >= 0 ? cellText(row[typeCol]) : '';
    const idText = idCol >= 0 ? cellText(row[idCol]) : '';
    const label = typeText || idText || `Row ${rowNumber}`;
    const boxId = matchShippingBox(idText, typeText);
    const parsedStock = parseStockCell(stockCol >= 0 ? row[stockCol] : '');
    const needText = needCol >= 0 ? row[needCol] : '';
    const parsedNeed = parseStockCell(needText);
    if (!useHeader && row.length > 3 && cellText(row[3]) !== '') warnings.add('shortfall_ignored');

    if (boxId) {
      const boxLabel = shippingById.get(boxId)?.label || label;
      if (parsedStock.status === 'blank') {
        skipped.push({ rowNumber, label: boxLabel, reason: 'blank_stock' });
        return;
      }
      if (parsedStock.status === 'bad') {
        skipped.push({ rowNumber, label: boxLabel, reason: 'invalid_stock' });
        return;
      }
      if (parsedNeed.status === 'ok' || (parsedNeed.status === 'bad' && cellText(needText) !== '')) {
        warnings.add('need_ignored');
      }
      if (pendingBoxes.has(boxId)) duplicateRows.push(rowNumber);
      pendingBoxes.set(boxId, parsedStock.qty);
      return;
    }

    const custom = matchCustomProduct(idText, typeText, products);
    if (custom) {
      if (parsedStock.status === 'blank') {
        skipped.push({ rowNumber, label: custom.name, reason: 'blank_stock' });
        return;
      }
      if (parsedStock.status === 'bad') {
        skipped.push({ rowNumber, label: custom.name, reason: 'invalid_stock' });
        return;
      }
      let needed = custom.needed;
      if (parsedNeed.status === 'ok') needed = parsedNeed.qty;
      else if (parsedNeed.status === 'bad' && cellText(needText) !== '') {
        skipped.push({ rowNumber, label: custom.name, reason: 'invalid_need' });
        return;
      }
      if (pendingProducts.has(custom.id)) duplicateRows.push(rowNumber);
      pendingProducts.set(custom.id, { stock: parsedStock.qty, needed });
      return;
    }

    const name = normalizeInventoryProductName(typeText);
    if (!name || name.length > MAX_PRODUCT_NAME) {
      skipped.push({ rowNumber, label, reason: 'invalid_name' });
      return;
    }
    if (parsedStock.status === 'blank') {
      skipped.push({ rowNumber, label: name, reason: 'blank_stock' });
      return;
    }
    if (parsedStock.status === 'bad') {
      skipped.push({ rowNumber, label: name, reason: 'invalid_stock' });
      return;
    }
    let needed = 0;
    if (parsedNeed.status === 'ok') needed = parsedNeed.qty;
    else if (parsedNeed.status === 'bad' && cellText(needText) !== '') {
      skipped.push({ rowNumber, label: name, reason: 'invalid_need' });
      return;
    }
    const nameKey = normalizeShippingBoxToken(name);
    if (pendingCreates.has(nameKey)) duplicateRows.push(rowNumber);
    pendingCreates.set(nameKey, {
      name,
      stock: parsedStock.qty,
      needed,
      shortfall: shippingBoxShortfall(parsedStock.qty, needed),
    });
  });

  const changes: InventoryImportChange[] = [];
  const unchanged: ShippingBoxImportPreview['unchanged'] = [];
  for (const row of shippingRows) {
    if (!pendingBoxes.has(row.boxId)) {
      unchanged.push({
        key: row.boxId,
        label: row.label,
        stock: row.stock,
        needed: row.needed,
        shortfall: row.shortfall,
        reason: 'not_in_file',
      });
      continue;
    }
    const toStock = pendingBoxes.get(row.boxId) as number;
    if (toStock === row.stock) {
      unchanged.push({
        key: row.boxId,
        label: row.label,
        stock: row.stock,
        needed: row.needed,
        shortfall: row.shortfall,
        reason: 'same_stock',
      });
      continue;
    }
    changes.push({
      kind: 'shipping_box',
      key: row.boxId,
      label: row.label,
      fromStock: row.stock,
      toStock,
      fromNeed: row.needed,
      toNeed: row.needed,
      shortfallAfter: shippingBoxShortfall(toStock, row.needed),
    });
  }
  for (const row of customRows) {
    const id = Number(row.key.slice(2));
    const pending = pendingProducts.get(id);
    if (!pending) {
      unchanged.push({
        key: row.key,
        label: row.label,
        stock: row.stock,
        needed: row.needed,
        shortfall: row.shortfall,
        reason: 'not_in_file',
      });
      continue;
    }
    if (pending.stock === row.stock && pending.needed === row.needed) {
      unchanged.push({
        key: row.key,
        label: row.label,
        stock: row.stock,
        needed: row.needed,
        shortfall: row.shortfall,
        reason: 'same_stock',
      });
      continue;
    }
    changes.push({
      kind: 'custom',
      key: row.key,
      label: row.label,
      fromStock: row.stock,
      toStock: pending.stock,
      fromNeed: row.needed,
      toNeed: pending.needed,
      shortfallAfter: shippingBoxShortfall(pending.stock, pending.needed),
    });
  }

  return {
    error: null,
    ignoredCapColumn,
    changes,
    additions: Array.from(pendingCreates.values()),
    unchanged,
    skipped,
    duplicateRows,
    warnings: Array.from(warnings),
  };
}

export function parseShippingBoxStockUpdates(
  input: unknown,
): { ok: true; updates: ShippingBoxStockUpdate[] } | { ok: false; error: string } {
  if (!Array.isArray(input) || input.length === 0) {
    return { ok: false, error: 'No updates' };
  }
  if (input.length > NESTIEE_SHIPPING_BOX_SLOTS.length) {
    return { ok: false, error: 'Too many updates' };
  }
  const updates: ShippingBoxStockUpdate[] = [];
  const seen = new Set<string>();
  for (const item of input) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Invalid update' };
    const boxId = String((item as { boxId?: unknown }).boxId || '').trim();
    const slot = NESTIEE_SHIPPING_BOX_SLOTS.find((candidate) => candidate.id === boxId);
    if (!slot) return { ok: false, error: `Unknown shipping box: ${boxId || '(blank)'}` };
    if (seen.has(slot.id)) return { ok: false, error: `Duplicate shipping box: ${slot.id}` };
    seen.add(slot.id);
    const quantity = parseStockCell((item as { quantity?: unknown }).quantity);
    if (quantity.status !== 'ok') return { ok: false, error: 'Quantity must be a whole number ≥ 0' };
    updates.push({ boxId: slot.id, quantity: quantity.qty });
  }
  return { ok: true, updates };
}

export type InventoryProductImportPayload = {
  shippingUpdates: ShippingBoxStockUpdate[];
  productUpdates: { id: number; quantity: number; needed: number }[];
  productCreates: { name: string; quantity: number; needed: number }[];
};

function readQtyField(value: unknown): number | null {
  const parsed = parseStockCell(value);
  return parsed.status === 'ok' ? parsed.qty : null;
}

export function parseInventoryProductImport(
  input: unknown,
): { ok: true; payload: InventoryProductImportPayload } | { ok: false; error: string } {
  if (!input || typeof input !== 'object') return { ok: false, error: 'Invalid update' };
  const body = input as {
    shippingUpdates?: unknown;
    productUpdates?: unknown;
    productCreates?: unknown;
  };
  const shippingParsed = Array.isArray(body.shippingUpdates) && body.shippingUpdates.length > 0
    ? parseShippingBoxStockUpdates(body.shippingUpdates)
    : { ok: true as const, updates: [] as ShippingBoxStockUpdate[] };
  if (!shippingParsed.ok) return shippingParsed;

  const productUpdates: InventoryProductImportPayload['productUpdates'] = [];
  const seenIds = new Set<number>();
  const updates = Array.isArray(body.productUpdates) ? body.productUpdates : [];
  if (updates.length > 500) return { ok: false, error: 'Too many updates' };
  for (const item of updates) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Invalid update' };
    const id = Number((item as { id?: unknown }).id);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, error: 'Invalid product' };
    if (seenIds.has(id)) return { ok: false, error: `Duplicate product: ${id}` };
    seenIds.add(id);
    const quantity = readQtyField((item as { quantity?: unknown }).quantity);
    const needed = readQtyField((item as { needed?: unknown }).needed);
    if (quantity == null || needed == null) return { ok: false, error: 'Quantity must be a whole number ≥ 0' };
    productUpdates.push({ id, quantity, needed });
  }

  const productCreates: InventoryProductImportPayload['productCreates'] = [];
  const seenNames = new Set<string>();
  const creates = Array.isArray(body.productCreates) ? body.productCreates : [];
  if (creates.length > 200) return { ok: false, error: 'Too many new products' };
  for (const item of creates) {
    if (!item || typeof item !== 'object') return { ok: false, error: 'Invalid update' };
    const name = normalizeInventoryProductName(String((item as { name?: unknown }).name || ''));
    if (!name || name.length > MAX_PRODUCT_NAME) return { ok: false, error: 'Invalid product name' };
    if (matchShippingBox('', name)) return { ok: false, error: `Product name matches a shipping box: ${name}` };
    const nameKey = normalizeShippingBoxToken(name);
    if (seenNames.has(nameKey)) return { ok: false, error: `Duplicate product: ${name}` };
    seenNames.add(nameKey);
    const quantity = readQtyField((item as { quantity?: unknown }).quantity);
    const needed = readQtyField((item as { needed?: unknown }).needed);
    if (quantity == null || needed == null) return { ok: false, error: 'Quantity must be a whole number ≥ 0' };
    productCreates.push({ name, quantity, needed });
  }

  if (
    shippingParsed.updates.length === 0 &&
    productUpdates.length === 0 &&
    productCreates.length === 0
  ) {
    return { ok: false, error: 'No updates' };
  }
  return {
    ok: true,
    payload: {
      shippingUpdates: shippingParsed.updates,
      productUpdates,
      productCreates,
    },
  };
}
