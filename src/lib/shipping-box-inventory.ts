/**
 * Nestiee shipping outer boxes (細箱 / 單套 / 雙套 / 三套) shown in Kitchen → 庫存.
 *
 * Need is derived from processing Nestiee orders. Shortfall is not stored:
 * shortfall = max(need − stock, 0). Spreadsheet import updates stock only.
 * Rows missing from a file are left unchanged (never deleted).
 * A column named 上限 is ignored; it is not a stored maximum.
 */

import {
  NESTIEE_SHIPPING_BOX_SLOTS,
  shippingBoxDisplayLabel,
  type NestieeShippingBoxId,
} from './nestiee-order-demand';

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

export type ShippingBoxImportSkipReason = 'unknown_box' | 'blank_stock' | 'invalid_stock';

export type ShippingBoxImportPreview = {
  error: 'missing_columns' | null;
  /** True when a header cell is 上限. That column is not applied. */
  ignoredCapColumn: boolean;
  changes: Array<{
    boxId: NestieeShippingBoxId;
    label: string;
    from: number;
    to: number;
    needed: number;
    shortfallAfter: number;
  }>;
  unchanged: Array<{
    boxId: NestieeShippingBoxId;
    label: string;
    stock: number;
    needed: number;
    shortfall: number;
    reason: 'not_in_file' | 'same_stock';
  }>;
  skipped: Array<{
    rowNumber: number;
    label: string;
    reason: ShippingBoxImportSkipReason;
  }>;
  /** Spreadsheet rows (1-based) that repeat a box. The later stock is used. */
  duplicateRows: number[];
  warnings: Array<'need_ignored' | 'shortfall_ignored' | 'cap_ignored'>;
};

export const SHIPPING_BOX_EXPORT_HEADERS = [
  'Box type 箱型',
  'Stock 庫存',
  'Need 需要',
  'Shortfall 尚欠',
  'Box id',
] as const;

const HEADER_ALIASES: Record<'id' | 'type' | 'stock' | 'need' | 'shortfall', string[]> = {
  shortfall: ['shortfall', '尚欠'],
  stock: ['stock', '庫存', 'quantity', 'qty', '數量'],
  need: ['need', '需要'],
  id: ['boxid', '箱型id', '箱id'],
  type: ['boxtype', '箱型', '產品類型', 'producttype', '產品', 'product', '類型'],
};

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
  for (const kind of ['shortfall', 'stock', 'need', 'id', 'type'] as const) {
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
    unchanged: [],
    skipped: [],
    duplicateRows: [],
    warnings: [],
    ...partial,
  };
}

export function previewShippingBoxStockImport(
  matrix: unknown[][],
  current: ShippingBoxStockSource[],
): ShippingBoxImportPreview {
  const rows = shippingBoxInventoryRows(current);
  const byId = new Map(rows.map((row) => [row.boxId, row]));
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

  if (headerLike && (!hasIdentity || !hasStock)) {
    return emptyPreview({
      error: 'missing_columns',
      ignoredCapColumn,
      unchanged: rows.map((row) => ({ ...row, reason: 'not_in_file' as const })),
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
  if (useHeader && headerKinds.has('need')) warnings.add('need_ignored');
  if (useHeader && headerKinds.has('shortfall')) warnings.add('shortfall_ignored');

  const pending = new Map<NestieeShippingBoxId, number>();
  const skipped: ShippingBoxImportPreview['skipped'] = [];
  const duplicateRows: number[] = [];

  body.forEach((row, index) => {
    const rowNumber = (useHeader ? 2 : 1) + index;
    if (rowIsEmpty(row)) return;
    const typeText = typeCol >= 0 ? cellText(row[typeCol]) : '';
    const idText = idCol >= 0 ? cellText(row[idCol]) : '';
    const boxId = matchShippingBox(idText, typeText);
    const label = typeText || idText || `Row ${rowNumber}`;
    if (!boxId) {
      skipped.push({ rowNumber, label, reason: 'unknown_box' });
      return;
    }
    const parsed = parseStockCell(stockCol >= 0 ? row[stockCol] : '');
    if (parsed.status === 'blank') {
      skipped.push({ rowNumber, label: byId.get(boxId)?.label || label, reason: 'blank_stock' });
      return;
    }
    if (parsed.status === 'bad') {
      skipped.push({ rowNumber, label: byId.get(boxId)?.label || label, reason: 'invalid_stock' });
      return;
    }
    if (pending.has(boxId)) duplicateRows.push(rowNumber);
    pending.set(boxId, parsed.qty);

    if (needCol >= 0 && cellText(row[needCol]) !== '') warnings.add('need_ignored');
    if (!useHeader && row.length > 3 && cellText(row[3]) !== '') warnings.add('shortfall_ignored');
  });

  const changes: ShippingBoxImportPreview['changes'] = [];
  const unchanged: ShippingBoxImportPreview['unchanged'] = [];
  for (const row of rows) {
    if (!pending.has(row.boxId)) {
      unchanged.push({ ...row, reason: 'not_in_file' });
      continue;
    }
    const to = pending.get(row.boxId) as number;
    if (to === row.stock) {
      unchanged.push({ ...row, reason: 'same_stock' });
      continue;
    }
    changes.push({
      boxId: row.boxId,
      label: row.label,
      from: row.stock,
      to,
      needed: row.needed,
      shortfallAfter: shippingBoxShortfall(to, row.needed),
    });
  }

  return {
    error: null,
    ignoredCapColumn,
    changes,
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
