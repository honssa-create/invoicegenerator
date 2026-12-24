/** Client-safe constants and types for the Kitchen fulfillment dashboard. */

import { NESTIEE_GIFT_BOX_TYPES } from './orders';
import {
  FINISHED_SKUS,
  finishedSkuLabel,
  type BomLine,
  type StockCheckLine,
} from './kitchen-bom';
import type { KitchenCatalog, KitchenFormulas } from './kitchen-catalog';
import { defaultKitchenCatalog } from './kitchen-catalog';

export {
  FINISHED_SKUS,
  FINISHED_CAPACITIES,
  FINISHED_FLAVORS,
  finishedSku,
  finishedSkuLabel,
  parseFinishedSku,
  expandGiftBoxBom,
  finishedShortfallsByCapacity,
  checkBomAgainstStock,
  bomIsSufficient,
  aggregateBomDemand,
  GIFT_BOX_BOMS,
  bomLineKey,
  applyBomQtyOverrides,
  normalizeBomQty,
  giftBoxBomNeedsBirdNestChoice,
  SUI_XIN_YAN_BING_G,
  SUI_XIN_BING_TANG_G,
  giftNeedKey,
  bottleNeedKey,
  type BomLine,
  type StockCheckLine,
  type MovementDeltas,
  type FinishedFlavorQtys,
} from './kitchen-bom';

export type {
  KitchenCatalog,
  KitchenFormulas,
  CatalogRawMaterial,
  CatalogGiftBoxType,
  CatalogCapacity,
  KitchenCatalogBundle,
} from './kitchen-catalog';

export {
  defaultKitchenCatalog,
  defaultKitchenFormulas,
  defaultKitchenCatalogBundle,
  finishedSkusFromCatalog,
  finishedSkuLabelFromCatalog,
  activeGiftBoxTypes,
  expandGiftBoxBomFrom,
  giftBoxQtyKey,
  uniqueCatalogId,
  isReserveRawMaterial,
  RESERVE_RAW_MATERIALS,
  giftBoxBomRawOptions,
  giftBoxBomRawSelectOptions,
  stewFormulaRawSelectOptions,
} from './kitchen-catalog';

export { isUntrackedStewIngredient, BIRD_NEST_FORMULA_PLACEHOLDER } from './kitchen-prep';

export const GIFT_BOX_TYPES = NESTIEE_GIFT_BOX_TYPES;

/** Minimum on-hand stock to keep for each gift-box kind. */
export const GIFT_BOX_MIN_STOCK = 10;
/** Minimum when 節日模式 (holiday mode) is on. */
export const GIFT_BOX_MIN_STOCK_HOLIDAY = 20;

export function giftBoxMinStock(holidayMode = false): number {
  return holidayMode ? GIFT_BOX_MIN_STOCK_HOLIDAY : GIFT_BOX_MIN_STOCK;
}

/** Preserve signed on-hand counts when reading from DB (negative stock allowed). */
export function kitchenStockQty(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** How many units to package to reach the minimum (0 if already at/above). */
export function giftBoxTopUpQty(quantity: number, minStock: number = GIFT_BOX_MIN_STOCK): number {
  const q = Number.isFinite(quantity) ? Math.floor(quantity) : 0;
  const min = Number.isFinite(minStock) ? Math.floor(minStock) : GIFT_BOX_MIN_STOCK;
  return Math.max(0, min - q);
}

export interface RawMaterialDef {
  name: string;
  unit: string;
  seedStock: number;
}

/** Raw materials tracked in kitchen inventory (restock + 隨心燉 BOM).
 *  頂級乾燕餅 ≡ 燕餅；燕窩冰糖 ≡ 冰糖. Defaults; runtime catalog may differ. */
export const RAW_MATERIALS: RawMaterialDef[] = defaultKitchenCatalog().rawMaterials.map((m) => ({
  name: m.name,
  unit: m.unit,
  seedStock: 0,
}));

/** Legacy raw names → canonical (fold stock on seed). */
export const RAW_MATERIAL_ALIASES: Record<string, string> = {
  頂級乾燕餅: '大燕餅',
  燕餅: '大燕餅',
  玻璃燉瓶: '75g玻璃燉瓶(大肚)',
  燕窩冰糖: '冰糖',
};

export const KITCHEN_ACTIONS = [
  'make_gift_box',
  'allocate_gift_box',
  'make_return_gift',
  'restock_raw',
  'take_spare',
  'record_defective',
  'wedding_packed',
  'adjust_stock',
  'complete_stew',
  'print_prep_sheet',
  'void',
] as const;
export type KitchenAction = (typeof KITCHEN_ACTIONS)[number];

export const KITCHEN_ACTION_LABELS: Record<KitchenAction, string> = {
  make_gift_box: '包裝禮盒',
  allocate_gift_box: '分配禮盒',
  make_return_gift: '包裝回禮',
  restock_raw: '補充原料',
  take_spare: '婚禮加單扣存貨',
  record_defective: '瑕疵品',
  wedding_packed: '包裝完成',
  adjust_stock: '庫存調整',
  complete_stew: '完成燉製',
  print_prep_sheet: '列印材料單',
  void: 'Void',
};

/** End-of-shift stock bottles taken from finished-bottle stock. Quantity is bottles removed. */
export function parseSpareTakenLines(
  raw: unknown,
  allowedSkus: Iterable<string>,
): { error?: string; lines: { sku: string; qty: number }[] } {
  const allowed = new Set(Array.from(allowedSkus, (sku) => String(sku || '').trim()).filter(Boolean));
  if (!Array.isArray(raw)) return { error: '請輸入婚禮加單扣存貨數量', lines: [] };
  const merged = new Map<string, number>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const sku = String((item as { sku?: unknown }).sku || '').trim();
    const qty = Math.floor(Number((item as { qty?: unknown }).qty));
    if (!sku || !Number.isFinite(qty) || qty === 0) continue;
    if (qty < 0) return { error: '婚禮加單扣存貨數量不可為負', lines: [] };
    if (!allowed.has(sku)) return { error: `未知存貨：${sku}`, lines: [] };
    merged.set(sku, (merged.get(sku) || 0) + qty);
  }
  const lines = Array.from(merged.entries()).map(([sku, qty]) => ({ sku, qty }));
  if (lines.length === 0) return { error: '請至少輸入一項婚禮加單扣存貨數量', lines: [] };
  return { lines };
}

/** Defective bottles pulled out of stock. Records quantity only; does not deduct 存貨. */
export function parseDefectiveBottleLines(
  raw: unknown,
  allowedSkus: Iterable<string>,
): { error?: string; lines: { sku: string; qty: number }[] } {
  const allowed = new Set(Array.from(allowedSkus, (sku) => String(sku || '').trim()).filter(Boolean));
  if (!Array.isArray(raw)) return { error: '請輸入瑕疵品數量', lines: [] };
  const merged = new Map<string, number>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const sku = String((item as { sku?: unknown }).sku || '').trim();
    const qty = Math.floor(Number((item as { qty?: unknown }).qty));
    if (!sku || !Number.isFinite(qty) || qty === 0) continue;
    if (qty < 0) return { error: '瑕疵品數量不可為負', lines: [] };
    if (!allowed.has(sku)) return { error: `未知存貨：${sku}`, lines: [] };
    merged.set(sku, (merged.get(sku) || 0) + qty);
  }
  const lines = Array.from(merged.entries()).map(([sku, qty]) => ({ sku, qty }));
  if (lines.length === 0) return { error: '請至少輸入一項瑕疵品數量', lines: [] };
  return { lines };
}

/** Show older kitchen history wording as 存貨 without rewriting stored rows. */
export function displayKitchenStockWording(text: string): string {
  return String(text || '')
    .replaceAll('備品數量', '婚禮加單扣存貨')
    .replaceAll('成品樽', '存貨');
}

export interface GiftBoxRow {
  boxType: string;
  label: string;
  quantity: number;
  needed: number;
}

export interface FinishedRow {
  sku: string;
  label: string;
  quantity: number;
  needed: number;
  /** 婚禮回禮 bottles for the same size/flavor SKU. */
  weddingQuantity?: number;
  weddingNeeded?: number;
}

export interface ShippingBoxRow {
  boxId: string;
  label: string;
  quantity: number;
  needed: number;
}

/** User-added kitchen inventory product. Need is manual; there is no order-demand formula. */
export interface InventoryProductRow {
  id: number;
  name: string;
  quantity: number;
  needed: number;
}

export interface AirColumnCapRow {
  capId: string;
  label: string;
  quantity: number;
  needed: number;
  used: number;
}

export interface RawRow {
  name: string;
  unit: string;
  quantity: number;
  needed: number;
}

/** Format raw qty for display: grams up to 3 decimals; count units as integers. */
export function formatRawQty(qty: number, unit: string): string {
  if (!Number.isFinite(qty)) return '0';
  if (unit === 'g') {
    const rounded = Math.round(qty * 1000) / 1000;
    return rounded.toFixed(3).replace(/\.?0+$/, '') || '0';
  }
  return String(Math.round(qty));
}

/** Round raw stock values: g → 3dp, others → integer. */
export function roundRawQty(qty: number, unit: string): number {
  if (!Number.isFinite(qty)) return 0;
  if (unit === 'g') return Math.round(qty * 1000) / 1000;
  return Math.round(qty);
}

export interface KitchenNeedLine {
  needKey: string;
  label: string;
  required: number;
  fulfilled: number;
  remaining: number;
  done: boolean;
}

export interface KitchenOpenOrder {
  id: number;
  referenceNumber: string;
  poNumber: string;
  status: string;
  type: 'nestiee' | 'return_gift';
  typeLabel: string;
  needs: KitchenNeedLine[];
  fullyFulfilled: boolean;
}

export interface KitchenMovement {
  id: number;
  action: KitchenAction;
  actionLabel: string;
  /** For void rows: label of the original action that was voided. */
  voidedActionLabel: string | null;
  summary: string;
  orderId: number | null;
  createdAt: string;
  createdBy: number;
  createdByName: string;
  voidedAt: string | null;
  voidedBy: number | null;
  voidedByName: string | null;
  voidsMovementId: number | null;
}

export interface KitchenDemand {
  giftBoxes: Record<string, number>;
  finished: Record<string, number>;
  wedding: Record<string, number>;
  raw: Record<string, number>;
  shippingBoxes: Record<string, number>;
  airColumnCaps: Record<string, number>;
}

export interface KitchenState {
  giftBoxes: GiftBoxRow[];
  finished: FinishedRow[];
  shippingBoxes: ShippingBoxRow[];
  /** Optional so older bootstrap payloads still type-check. Loaded with the inventory slice. */
  inventoryProducts?: InventoryProductRow[];
  airColumnCaps: AirColumnCapRow[];
  raw: RawRow[];
  demand: KitchenDemand;
  openOrders: KitchenOpenOrder[];
  movements: KitchenMovement[];
  isAdmin: boolean;
  /** Org-wide: elevate gift-box min stock (admin toggle). */
  holidayMode: boolean;
  catalog: KitchenCatalog;
  formulas: KitchenFormulas;
}

export function formatBomConsumption(lines: BomLine[]): string {
  return lines
    .map((l) =>
      l.kind === 'finished'
        ? `−${l.qty} ${finishedSkuLabel(l.sku)}`
        : `−${l.qty} ${l.name}`
    )
    .join(' · ');
}

export function formatStockStatus(check: StockCheckLine, unit = 'g'): string {
  const have =
    check.kind === 'raw' ? formatRawQty(check.have, unit) : String(Math.round(check.have));
  return `${have} / ${check.enough ? '足夠' : '不足'}`;
}
