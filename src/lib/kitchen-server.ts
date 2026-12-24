import db from './db';
import {
  RAW_MATERIAL_ALIASES,
  KITCHEN_ACTION_LABELS,
  displayKitchenStockWording,
  parseSpareTakenLines,
  parseDefectiveBottleLines,
  roundRawQty,
  formatRawQty,
  kitchenStockQty,
  type InventoryProductRow,
  type KitchenState,
  type KitchenOpenOrder,
  type KitchenNeedLine,
  type KitchenMovement,
  type KitchenAction,
  type KitchenCatalog,
  type KitchenFormulas,
} from './kitchen';
import {
  expandGiftBoxBom,
  applyBomQtyOverrides,
  aggregateBomDemand,
  finishedSku,
  finishedSkuLabel,
  finishedShortfallsByCapacity,
  giftNeedKey,
  bottleNeedKey,
  reverseMovementDeltas,
  wouldGoNegative,
  type BomLine,
  type MovementDeltas,
  type StockMaps,
} from './kitchen-bom';
import {
  activeGiftBoxTypes,
  finishedSkusFromCatalog,
  finishedSkuLabelFromCatalog,
  type CatalogGiftBoxType,
  type KitchenCatalogBundle,
} from './kitchen-catalog';
import { ensureCatalogStockRows, loadKitchenCatalog } from './kitchen-catalog-server';
import { sumDefectiveBottlesByScheduleProduct } from './kitchen-production-schedule';
import {
  NESTIEE_ORDER_TYPE,
  WEDDING_GIFT_ORDER_TYPE,
  hydrateNestieeGiftBoxQtys,
  isOrderShipped,
  mapWeddingCapacityToPrep,
  orderTypeFromFields,
  weddingStatusReachedPacked,
} from './orders';
import {
  NESTIEE_AIR_COLUMN_CAP_SLOTS,
  NESTIEE_SHIPPING_BOX_SLOTS,
  NESTIEE_PROCESSING_STATUS,
  giftCountForOrderShippingBoxes,
  mapAirColumnCapsForGiftCount,
  mapShippingBoxesForGiftCount,
  shippingBoxDisplayLabel,
  summarizeNestieeAirColumnCapsNeeded,
  summarizeNestieeUsedAirColumnCaps,
  totalGiftBoxesInOrder,
  type NestieeAirColumnCapId,
  type NestieeDateFilterType,
  type NestieeShippingBoxId,
} from './nestiee-order-demand';
import { kitchenShortagesFromNeeds, type KitchenShortage } from './kitchen-ship-allocate';
import {
  normalizeInventoryProductName,
  normalizeShippingBoxToken,
  parseInventoryProductImport,
  parseShippingBoxStockUpdates,
} from './shipping-box-inventory';
import { planShipDeductions, planStewDeductions, type PlannedDeduction } from './deduction-rules';
import { ensureKitchenDeductionRules, listDeductionRules } from './deduction-rules-server';
import {
  aggregateRawNeedsFromPrepOrders,
  bomRawDisplayLabel,
  isUntrackedStewIngredient,
  parseBirdNestType,
  resolveRawStockName,
  type BirdNestType,
  type PrepCapacity,
  type PrepFlavor,
  type PrepOrderType,
  type PrepStatus,
} from './kitchen-prep';

// Re-export PrepFlavor mapping used for 回禮 bottles
const WEDDING_FLAVOR_KEYS: { prep: PrepFlavor; actualKey: string; clientKey: string }[] = [
  { prep: 'rock_sugar', actualKey: 'actual_qty_rock_sugar', clientKey: 'qty_rock_sugar' },
  { prep: 'osmanthus', actualKey: 'actual_qty_osmanthus', clientKey: 'qty_osmanthus' },
  { prep: 'red_date', actualKey: 'actual_qty_red_date', clientKey: 'qty_red_date' },
];

function fieldNum(fields: Record<string, unknown>, k: string): number {
  const v = fields[k];
  const num = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(num)) return 0;
  return Math.max(0, Math.floor(num));
}

function effectiveFlavorQty(fields: Record<string, unknown>, actualKey: string, clientKey: string): number {
  const raw = fields[actualKey];
  const hasActual = raw !== undefined && String(raw).trim() !== '';
  return hasActual ? fieldNum(fields, actualKey) : fieldNum(fields, clientKey);
}

function parseFields(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** Process-local: avoid re-running seed INSERT chatter on every kitchen request. */
const seededOwnerIds = new Set<number>();

/** Process-local cache — kitchen data owner is stable for the process lifetime. */
let cachedKitchenOwnerId: number | null = null;

/** Shared kitchen data owner — prep schedule + inventory visible company-wide. */
export async function resolveKitchenOwnerUserId(): Promise<number> {
  if (cachedKitchenOwnerId != null) return cachedKitchenOwnerId;

  const configured = Number(process.env.KITCHEN_OWNER_USER_ID || process.env.HUB_OWNER_USER_ID);
  if (Number.isFinite(configured) && configured > 0) {
    cachedKitchenOwnerId = configured;
    return configured;
  }

  const admin = (await db
    .prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1")
    .get()) as { id: number } | undefined;
  if (admin) {
    cachedKitchenOwnerId = admin.id;
    return admin.id;
  }

  const anyUser = (await db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get()) as
    | { id: number }
    | undefined;
  if (!anyUser) throw new Error('No users in database — register an account first');
  cachedKitchenOwnerId = anyUser.id;
  return anyUser.id;
}

function isShippedKitchenStatus(
  status: string | null | undefined,
  fields: Record<string, unknown>,
): boolean {
  return isOrderShipped({ status: status ?? '', fields });
}

export async function ensureSeed(userId: number, catalog: KitchenCatalog) {
  if (seededOwnerIds.has(userId)) return;

  await ensureCatalogStockRows(userId, catalog);

  // Fold legacy alias rows (頂級乾燕餅→燕餅, 燕窩冰糖→冰糖) into canonical stock.
  const aliasNames = Object.keys(RAW_MATERIAL_ALIASES);
  if (aliasNames.length > 0) {
    const ph = aliasNames.map(() => '?').join(', ');
    const aliasRows = (await db
      .prepare(
        `SELECT name, total_stock, allocated_stock FROM kitchen_raw WHERE user_id = ? AND name IN (${ph})`
      )
      .all(userId, ...aliasNames)) as { name: string; total_stock: number; allocated_stock: number }[];

    for (const aliasRow of aliasRows) {
      const canonical = RAW_MATERIAL_ALIASES[aliasRow.name];
      if (!canonical) continue;
      const total = Number(aliasRow.total_stock) || 0;
      const alloc = Number(aliasRow.allocated_stock) || 0;
      if (total !== 0 || alloc !== 0) {
        const def = catalog.rawMaterials.find((m) => m.name === canonical);
        await ensureRawRow(userId, canonical, def?.unit || 'g');
        await db
          .prepare(
            'UPDATE kitchen_raw SET total_stock = total_stock + ?, allocated_stock = allocated_stock + ? WHERE user_id = ? AND name = ?'
          )
          .run(total, alloc, userId, canonical);
      }
      await db.prepare('DELETE FROM kitchen_raw WHERE user_id = ? AND name = ?').run(userId, aliasRow.name);
    }
  }

  seededOwnerIds.add(userId);
}

/** Call after catalog edits so newly added SKUs/raw/boxes get stock rows. */
export function invalidateKitchenSeedCache(userId?: number) {
  if (userId == null) seededOwnerIds.clear();
  else seededOwnerIds.delete(userId);
}

async function ensureFinishedRow(userId: number, sku: string) {
  await db.prepare('INSERT OR IGNORE INTO kitchen_finished (user_id, sku, quantity) VALUES (?, ?, 0)').run(userId, sku);
}

async function ensureGiftRow(userId: number, boxType: string) {
  await db.prepare('INSERT OR IGNORE INTO kitchen_gift_boxes (user_id, box_type, quantity) VALUES (?, ?, 0)').run(userId, boxType);
}

async function ensureRawRow(userId: number, name: string, unit = 'g') {
  await db
    .prepare('INSERT OR IGNORE INTO kitchen_raw (user_id, name, unit, total_stock, allocated_stock) VALUES (?, ?, ?, 0, 0)')
    .run(userId, name, unit);
}

async function ensureShippingBoxRow(userId: number, boxId: string) {
  await db
    .prepare('INSERT OR IGNORE INTO kitchen_shipping_boxes (user_id, box_id, quantity) VALUES (?, ?, 0)')
    .run(userId, boxId);
}

export async function loadInventoryProducts(userId: number): Promise<InventoryProductRow[]> {
  const rows = (await db
    .prepare(
      'SELECT id, name, quantity, needed FROM kitchen_inventory_products WHERE user_id = ? ORDER BY name, id',
    )
    .all(userId)) as { id: number; name: string; quantity: number; needed: number }[];
  return rows.map((row) => ({
    id: Number(row.id),
    name: row.name,
    quantity: Number(row.quantity) || 0,
    needed: Number(row.needed) || 0,
  }));
}

async function ensureAirColumnCapRow(userId: number, capId: string) {
  await db
    .prepare('INSERT OR IGNORE INTO kitchen_air_column_caps (user_id, cap_id, quantity) VALUES (?, ?, 0)')
    .run(userId, capId);
}

type KitchenStockMaps = StockMaps & {
  shippingBoxes: Record<string, number>;
  airColumnCaps: Record<string, number>;
};

async function loadStockMaps(userId: number, catalog: KitchenCatalog): Promise<KitchenStockMaps> {
  const skus = finishedSkusFromCatalog(catalog);
  const skuSet = new Set(skus);
  const rawDefs = catalog.rawMaterials.filter((m) => !isUntrackedStewIngredient(m.name));
  const giftTypes = catalog.giftBoxTypes;

  const [finishedRows, rawRows, giftRows, shippingRows, airCapRows] = await Promise.all([
    db
      .prepare('SELECT sku, quantity, wedding_quantity FROM kitchen_finished WHERE user_id = ?')
      .all(userId) as Promise<{ sku: string; quantity: number; wedding_quantity: number }[]>,
    db
      .prepare('SELECT name, total_stock FROM kitchen_raw WHERE user_id = ?')
      .all(userId) as Promise<{ name: string; total_stock: number }[]>,
    db
      .prepare('SELECT box_type, quantity FROM kitchen_gift_boxes WHERE user_id = ?')
      .all(userId) as Promise<{ box_type: string; quantity: number }[]>,
    db
      .prepare('SELECT box_id, quantity FROM kitchen_shipping_boxes WHERE user_id = ?')
      .all(userId) as Promise<{ box_id: string; quantity: number }[]>,
    db
      .prepare('SELECT cap_id, quantity FROM kitchen_air_column_caps WHERE user_id = ?')
      .all(userId) as Promise<{ cap_id: string; quantity: number }[]>,
  ]);

  const finished: Record<string, number> = {};
  const wedding: Record<string, number> = {};
  for (const sku of skus) {
    finished[sku] = 0;
    wedding[sku] = 0;
  }
  for (const r of finishedRows) {
    if (skuSet.has(r.sku)) {
      finished[r.sku] = Number(r.quantity) || 0;
      wedding[r.sku] = Number(r.wedding_quantity) || 0;
    }
  }

  const raw: Record<string, number> = {};
  for (const m of rawDefs) raw[m.name] = 0;
  for (const r of rawRows) {
    const def = rawDefs.find((m) => m.name === r.name);
    if (!def) continue;
    raw[r.name] = roundRawQty(kitchenStockQty(r.total_stock), def.unit || 'g');
  }

  const giftBoxes: Record<string, number> = {};
  for (const g of giftTypes) giftBoxes[g.id] = 0;
  for (const r of giftRows) {
    if (giftBoxes[r.box_type] !== undefined || giftTypes.some((g) => g.id === r.box_type)) {
      giftBoxes[r.box_type] = kitchenStockQty(r.quantity);
    }
  }

  const shippingBoxes: Record<string, number> = {};
  for (const slot of NESTIEE_SHIPPING_BOX_SLOTS) shippingBoxes[slot.id] = 0;
  for (const r of shippingRows) {
    if (shippingBoxes[r.box_id] !== undefined) {
      shippingBoxes[r.box_id] = Number(r.quantity) || 0;
    }
  }

  const airColumnCaps: Record<string, number> = {};
  for (const slot of NESTIEE_AIR_COLUMN_CAP_SLOTS) airColumnCaps[slot.id] = 0;
  for (const r of airCapRows) {
    if (airColumnCaps[r.cap_id] !== undefined) {
      airColumnCaps[r.cap_id] = Number(r.quantity) || 0;
    }
  }

  return { finished, raw, giftBoxes, shippingBoxes, airColumnCaps, wedding };
}

async function loadFulfillments(userId: number): Promise<Map<string, number>> {
  const rows = (await db
    .prepare('SELECT order_id, need_key, fulfilled_qty FROM kitchen_order_fulfillments WHERE user_id = ?')
    .all(userId)) as { order_id: number; need_key: string; fulfilled_qty: number }[];
  const map = new Map<string, number>();
  for (const r of rows) {
    map.set(`${r.order_id}::${r.need_key}`, Number(r.fulfilled_qty) || 0);
  }
  return map;
}

function fulfilledOf(map: Map<string, number>, orderId: number, needKey: string): number {
  return map.get(`${orderId}::${needKey}`) || 0;
}

interface OrderRow {
  id: number;
  reference_number: string;
  po_number: string | null;
  name: string | null;
  order_type: string | null;
  fields_json: string | null;
  status?: string | null;
}

function isNestieeProcessingStatus(status: string | null | undefined): boolean {
  return String(status || '').trim() === NESTIEE_PROCESSING_STATUS;
}

/** Nestiee gift-box / shipping demand rolls up processing orders only (matches orders dashboard). */
function nestieeOrderCountsForKitchenDemand(order: KitchenOpenOrder): boolean {
  return order.type !== 'nestiee' || isNestieeProcessingStatus(order.status);
}

export { isNestieeProcessingStatus, nestieeOrderCountsForKitchenDemand };

/** Merge denormalized orders.order_type into parsed fields_json for kitchen reads. */
export function orderFieldsFromRow(row: Pick<OrderRow, 'fields_json' | 'order_type'>): Record<string, unknown> {
  const fields = parseFields(row.fields_json);
  const columnType = String(row.order_type || '').trim();
  if (columnType && !orderTypeFromFields(fields)) {
    fields.order_type = columnType;
  }
  return fields;
}

function nestieeNeeds(
  order: OrderRow,
  fields: Record<string, unknown>,
  fulfillments: Map<string, number>,
  giftTypes: CatalogGiftBoxType[]
): KitchenNeedLine[] {
  const hydrated = hydrateNestieeGiftBoxQtys({ ...fields });
  const needs: KitchenNeedLine[] = [];
  for (const g of giftTypes) {
    if (!g.active) continue;
    const required = fieldNum(hydrated, g.qtyKey);
    if (required <= 0) continue;
    const needKey = giftNeedKey(g.id);
    const fulfilled = Math.min(required, fulfilledOf(fulfillments, order.id, needKey));
    const remaining = Math.max(0, required - fulfilled);
    needs.push({
      needKey,
      label: `${g.label} ×${required}`,
      required,
      fulfilled,
      remaining,
      done: remaining === 0,
    });
  }
  return needs;
}

function returnGiftNeeds(
  order: OrderRow,
  fields: Record<string, unknown>,
  fulfillments: Map<string, number>,
  catalog: KitchenCatalog
): KitchenNeedLine[] {
  const capacityRaw = typeof fields.bottle_capacity === 'string' ? fields.bottle_capacity : '';
  const prepCap = mapWeddingCapacityToPrep(capacityRaw);
  if (!prepCap) return [];
  const needs: KitchenNeedLine[] = [];
  for (const fk of WEDDING_FLAVOR_KEYS) {
    const required = effectiveFlavorQty(fields, fk.actualKey, fk.clientKey);
    if (required <= 0) continue;
    const sku = finishedSku(prepCap, fk.prep);
    const needKey = bottleNeedKey(sku);
    const fulfilled = Math.min(required, fulfilledOf(fulfillments, order.id, needKey));
    const remaining = Math.max(0, required - fulfilled);
    needs.push({
      needKey,
      label: `${finishedSkuLabelFromCatalog(sku, catalog)} ×${required}`,
      required,
      fulfilled,
      remaining,
      done: remaining === 0,
    });
  }
  return needs;
}

const KITCHEN_OPEN_FIELD_KEYS = [
  'order_type',
  'nestiee_lines',
  'bottle_capacity',
  'qty_rock_sugar',
  'qty_osmanthus',
  'qty_red_date',
  'actual_qty_rock_sugar',
  'actual_qty_osmanthus',
  'actual_qty_red_date',
] as const;

/** jsonb object of the fields the open-order list reads. Not the full fields_json blob. */
export function kitchenOpenOrderFieldsSql(qtyKeys: string[]): string {
  const keys: string[] = [...KITCHEN_OPEN_FIELD_KEYS];
  for (const raw of qtyKeys) {
    const key = String(raw || '').trim();
    if (!/^[A-Za-z0-9_]+$/.test(key)) continue;
    keys.push(key, `${key}_manual`);
  }
  const unique = Array.from(new Set(keys));
  const parts = unique.map((key) => `'${key}', j.fj->'${key}'`).join(', ');
  return `jsonb_strip_nulls(jsonb_build_object(${parts}))::text`;
}

export function kitchenOpenOrdersSelectSql(qtyKeys: string[]): string {
  return `SELECT o.id, o.reference_number, o.po_number, o.name, o.status, o.order_type,
       ${kitchenOpenOrderFieldsSql(qtyKeys)} AS fields_json
       FROM orders o
       LEFT JOIN LATERAL (
         SELECT CASE
           WHEN o.fields_json IS NULL OR btrim(o.fields_json) = '' THEN '{}'::jsonb
           ELSE o.fields_json::jsonb
         END AS fj
       ) AS j ON true`;
}

async function loadOpenOrders(
  userId: number,
  fulfillments: Map<string, number>,
  catalog: KitchenCatalog
): Promise<{
  orders: KitchenOpenOrder[];
  shippingDemand: Record<string, number>;
  airColumnCapDemand: Record<string, number>;
}> {
  const qtyKeys = catalog.giftBoxTypes.map((g) => g.qtyKey);
  const rows = (await db
    .prepare(
      `${kitchenOpenOrdersSelectSql(qtyKeys)}
       WHERE o.user_id = ?
         AND (
           o.order_type IN (?, ?)
           OR COALESCE(j.fj->>'order_type', '') IN (?, ?)
         )
         AND COALESCE(TRIM(o.status), '') <> '已寄出 SENT'
         AND (o.status IS NULL OR o.status !~* '\\ySENT\\y')
       ORDER BY o.id DESC`
    )
    .all(userId, NESTIEE_ORDER_TYPE, WEDDING_GIFT_ORDER_TYPE, NESTIEE_ORDER_TYPE, WEDDING_GIFT_ORDER_TYPE)) as OrderRow[];

  const giftTypes = catalog.giftBoxTypes;
  const activeGiftTypes = giftTypes.filter((g) => g.active);
  const shippingDemand: Record<string, number> = {};
  for (const slot of NESTIEE_SHIPPING_BOX_SLOTS) shippingDemand[slot.id] = 0;
  const airColumnCapDemand: Record<string, number> = {};
  for (const slot of NESTIEE_AIR_COLUMN_CAP_SLOTS) airColumnCapDemand[slot.id] = 0;
  const out: KitchenOpenOrder[] = [];
  for (const row of rows) {
    const fields = orderFieldsFromRow(row);
    // Hide shipped orders from the kitchen list.
    if (isShippedKitchenStatus(row.status, fields)) continue;

    const ot = orderTypeFromFields(fields) || '';
    let type: 'nestiee' | 'return_gift' | null = null;
    let typeLabel = '';
    let needs: KitchenNeedLine[] = [];

    if (ot === NESTIEE_ORDER_TYPE) {
      type = 'nestiee';
      typeLabel = 'Nestiee';
      needs = nestieeNeeds(row, fields, fulfillments, giftTypes);
      if (isNestieeProcessingStatus(row.status)) {
        const hydrated = hydrateNestieeGiftBoxQtys({ ...fields });
        const giftTotal = totalGiftBoxesInOrder(hydrated, activeGiftTypes);
        const shipping = mapShippingBoxesForGiftCount(giftCountForOrderShippingBoxes(giftTotal));
        for (const id of Object.keys(shipping) as NestieeShippingBoxId[]) {
          shippingDemand[id] += shipping[id];
        }
        const caps = mapAirColumnCapsForGiftCount(giftTotal);
        for (const id of Object.keys(caps) as NestieeAirColumnCapId[]) {
          airColumnCapDemand[id] += caps[id];
        }
      }
    } else if (ot === WEDDING_GIFT_ORDER_TYPE) {
      type = 'return_gift';
      typeLabel = '回禮';
      needs = returnGiftNeeds(row, fields, fulfillments, catalog);
    } else {
      continue;
    }

    if (needs.length === 0) continue;
    const fullyFulfilled = needs.every((n) => n.done);

    out.push({
      id: row.id,
      referenceNumber: row.reference_number,
      poNumber: row.po_number?.trim() || '',
      status: String(row.status || '').trim(),
      type,
      typeLabel,
      needs,
      fullyFulfilled,
    });
  }

  // Pending first, then completed — so attention items stay on top.
  out.sort((a, b) => {
    if (a.fullyFulfilled !== b.fullyFulfilled) return a.fullyFulfilled ? 1 : -1;
    return b.id - a.id;
  });
  return { orders: out, shippingDemand, airColumnCapDemand };
}

function computeDemand(
  openOrders: KitchenOpenOrder[],
  giftBoxBoms: Record<string, BomLine[]>,
  shippingDemand: Record<string, number> = {},
  airColumnCapDemand: Record<string, number> = {}
): KitchenState['demand'] {
  const giftBoxes: Record<string, number> = {};
  const finished: Record<string, number> = {};
  const wedding: Record<string, number> = {};
  const raw: Record<string, number> = {};

  for (const o of openOrders) {
    if (!nestieeOrderCountsForKitchenDemand(o)) continue;
    for (const n of o.needs) {
      if (n.remaining <= 0) continue;
      if (n.needKey.startsWith('gift:')) {
        const boxType = n.needKey.slice(5);
        giftBoxes[boxType] = (giftBoxes[boxType] || 0) + n.remaining;
        const bom = expandGiftBoxBom(boxType, n.remaining, giftBoxBoms);
        const agg = aggregateBomDemand(bom);
        for (const [sku, qty] of Object.entries(agg.finished)) {
          finished[sku] = (finished[sku] || 0) + qty;
        }
        // Raw needed is driven by unfinished kitchen prep orders (see getState).
      } else if (n.needKey.startsWith('bottle:')) {
        const sku = n.needKey.slice(7);
        if (!weddingStatusReachedPacked(o.status)) {
          wedding[sku] = (wedding[sku] || 0) + n.remaining;
        }
      }
    }
  }
  const shippingBoxes: Record<string, number> = {};
  for (const slot of NESTIEE_SHIPPING_BOX_SLOTS) {
    shippingBoxes[slot.id] = shippingDemand[slot.id] || 0;
  }
  const airColumnCaps: Record<string, number> = {};
  for (const slot of NESTIEE_AIR_COLUMN_CAP_SLOTS) {
    airColumnCaps[slot.id] = airColumnCapDemand[slot.id] || 0;
  }
  return { giftBoxes, finished, wedding, raw, shippingBoxes, airColumnCaps };
}

async function loadUnfinishedPrepRawDemand(
  userId: number,
  formulas: KitchenFormulas
): Promise<Record<string, number>> {
  const rows = (await db
    .prepare(
      `SELECT capacity, order_type, status, qty_osmanthus, qty_red_date, qty_rock_sugar,
              actual_qty_osmanthus, actual_qty_red_date, actual_qty_rock_sugar,
              bird_nest_osmanthus, bird_nest_red_date, bird_nest_rock_sugar,
              lines_json
       FROM kitchen_prep_orders
       WHERE user_id = ? AND status != 'completed'`
    )
    .all(userId)) as {
    capacity: PrepCapacity;
    order_type: PrepOrderType;
    status: PrepStatus;
    qty_osmanthus: number;
    qty_red_date: number;
    qty_rock_sugar: number;
    actual_qty_osmanthus: number | null;
    actual_qty_red_date: number | null;
    actual_qty_rock_sugar: number | null;
    bird_nest_osmanthus: string | null;
    bird_nest_red_date: string | null;
    bird_nest_rock_sugar: string | null;
    lines_json: string | null;
  }[];
  return aggregateRawNeedsFromPrepOrders(rows, formulas.stewFormulas);
}

export async function loadKitchenMovements(userId: number): Promise<KitchenMovement[]> {
  const rows = (await db
    .prepare(
      `SELECT m.id, m.action, m.details_json, m.order_id, m.created_at, m.created_by,
              m.voided_at, m.voided_by, m.voids_movement_id,
              u.name AS created_by_name,
              v.name AS voided_by_name
       FROM kitchen_movements m
       JOIN users u ON u.id = m.created_by
       LEFT JOIN users v ON v.id = m.voided_by
       WHERE m.user_id = ?
         AND m.action != 'void'
       ORDER BY m.created_at DESC, m.id DESC
       LIMIT 100`
    )
    .all(userId)) as {
    id: number;
    action: string;
    details_json: string;
    order_id: number | null;
    created_at: string;
    created_by: number;
    voided_at: string | null;
    voided_by: number | null;
    voids_movement_id: number | null;
    created_by_name: string;
    voided_by_name: string | null;
  }[];

  return rows.map((r) => {
    let summary = '';
    try {
      const d = JSON.parse(r.details_json || '{}') as { summary?: string };
      summary = d.summary || '';
    } catch {
      summary = '';
    }
    const action = r.action as KitchenAction;
    return {
      id: r.id,
      action,
      actionLabel: KITCHEN_ACTION_LABELS[action] || r.action,
      voidedActionLabel: null,
      summary: displayKitchenStockWording(summary),
      orderId: r.order_id,
      createdAt: r.created_at,
      createdBy: r.created_by,
      createdByName: r.created_by_name || '',
      voidedAt: r.voided_at,
      voidedBy: r.voided_by,
      voidedByName: r.voided_by_name,
      voidsMovementId: r.voids_movement_id,
    };
  });
}

export interface GetStateOptions {
  isAdmin?: boolean;
  /** Default true. Set false for lite dashboard loads (lazy-fetch movements). */
  includeMovements?: boolean;
  /** Default true. Set false to skip DB stock reads (quantities stay 0; needed still computed). */
  includeInventory?: boolean;
  /** Default true. Set false to skip open-order reads (empty list until lazy-loaded). */
  includeOrders?: boolean;
  /** When set, skips a second loadKitchenCatalog inside getState (bootstrap / combined routes). */
  catalogBundle?: KitchenCatalogBundle;
  /**
   * Default follows includeInventory. Set false on lite shell bootstrap to skip kitchen_prep_orders scan.
   */
  includePrepRawDemand?: boolean;
}

const EMPTY_STOCK: KitchenStockMaps = {
  finished: {},
  wedding: {},
  raw: {},
  giftBoxes: {},
  shippingBoxes: {},
  airColumnCaps: {},
};

function buildInventoryRows(
  catalog: KitchenCatalog,
  stock: KitchenStockMaps,
  demand: KitchenState['demand'],
  airColumnCapUsed: Record<string, number> = {}
): Pick<KitchenState, 'giftBoxes' | 'finished' | 'raw' | 'shippingBoxes' | 'airColumnCaps'> {
  const giftBoxes = activeGiftBoxTypes(catalog).map((g) => ({
    boxType: g.id,
    label: g.label,
    quantity: kitchenStockQty(stock.giftBoxes[g.id]),
    needed: demand.giftBoxes[g.id] || 0,
  }));

  const finished = finishedSkusFromCatalog(catalog).map((sku) => ({
    sku,
    label: finishedSkuLabelFromCatalog(sku, catalog),
    quantity: stock.finished[sku] || 0,
    needed: demand.finished[sku] || 0,
    weddingQuantity: stock.wedding?.[sku] || 0,
    weddingNeeded: demand.wedding?.[sku] || 0,
  }));

  const raw = [...catalog.rawMaterials]
    .filter((m) => !isUntrackedStewIngredient(m.name))
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((m) => ({
      name: m.name,
      unit: m.unit,
      quantity: roundRawQty(stock.raw[m.name] || 0, m.unit),
      needed: roundRawQty(demand.raw[m.name] || 0, m.unit),
    }));

  const shippingBoxes = NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => ({
    boxId: slot.id,
    label: shippingBoxDisplayLabel(slot),
    quantity: stock.shippingBoxes[slot.id] || 0,
    needed: demand.shippingBoxes[slot.id] || 0,
  }));

  const airColumnCaps = NESTIEE_AIR_COLUMN_CAP_SLOTS.map((slot) => ({
    capId: slot.id,
    label: slot.label,
    quantity: stock.airColumnCaps[slot.id] || 0,
    needed: demand.airColumnCaps[slot.id] || 0,
    used: airColumnCapUsed[slot.id] || 0,
  }));

  return { giftBoxes, finished, raw, shippingBoxes, airColumnCaps };
}

export type KitchenInventorySlice = Pick<
  KitchenState,
  'giftBoxes' | 'finished' | 'raw' | 'shippingBoxes' | 'airColumnCaps' | 'demand' | 'inventoryProducts'
>;

export type KitchenInventoryDateOpts = {
  dateStart?: string;
  dateEnd?: string;
  dateFilterType?: NestieeDateFilterType;
};

async function loadNestieeOrdersForPackagingStats(userId: number) {
  const rows = (await db
    .prepare(
      `SELECT status, fields_json, order_type, created_at
       FROM orders
       WHERE user_id = ?
         AND (
           order_type = ?
           OR COALESCE(fields_json::jsonb->>'order_type', '') = ?
         )
       ORDER BY id DESC`
    )
    .all(userId, NESTIEE_ORDER_TYPE, NESTIEE_ORDER_TYPE)) as Array<{
    status: string | null;
    fields_json: string | null;
    order_type: string | null;
    created_at: string | null;
  }>;

  return rows.map((row) => {
    let fields: Record<string, unknown> = {};
    if (row.fields_json) {
      try {
        const v = JSON.parse(row.fields_json);
        if (v && typeof v === 'object') fields = v as Record<string, unknown>;
      } catch {
        /* ignore */
      }
    }
    if (row.order_type && !fields.order_type) fields.order_type = row.order_type;
    return {
      status: row.status || '',
      fields,
      created_at: row.created_at || '',
    };
  });
}

/** Nestiee shipping-box stock vs open-order need (no full inventory slice). */
export async function getKitchenShippingBoxInventoryRows(
  userId: number,
  catalogBundle?: KitchenCatalogBundle,
): Promise<Array<{ boxId: string; label: string; quantity: number; needed: number }>> {
  const bundle = catalogBundle ?? await loadKitchenCatalog(userId);
  const { catalog } = bundle;
  await ensureSeed(userId, catalog);
  const [stock, open] = await Promise.all([
    loadStockMaps(userId, catalog),
    getOpenOrdersSlice(userId, bundle),
  ]);
  return NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => ({
    boxId: slot.id,
    label: shippingBoxDisplayLabel(slot),
    quantity: stock.shippingBoxes[slot.id] || 0,
    needed: open.demand.shippingBoxes[slot.id] || 0,
  }));
}

export type ProductInventoryTable = {
  shippingBoxes: Array<{ boxId: string; label: string; quantity: number; needed: number }>;
  inventoryProducts: InventoryProductRow[];
};

/**
 * Same 產品庫存 rows used on Stock Planning: four outer boxes plus supply products.
 * Reads kitchen_shipping_boxes and kitchen_inventory_products; does not copy them.
 */
export async function getProductInventoryTable(
  userId: number,
  catalogBundle?: KitchenCatalogBundle,
): Promise<ProductInventoryTable> {
  const bundle = catalogBundle ?? await loadKitchenCatalog(userId);
  const [shippingBoxes, inventoryProducts] = await Promise.all([
    getKitchenShippingBoxInventoryRows(userId, bundle),
    loadInventoryProducts(userId),
  ]);
  return { shippingBoxes, inventoryProducts };
}

export function productInventoryFromKitchenState(state: KitchenState): ProductInventoryTable {
  return {
    shippingBoxes: state.shippingBoxes ?? [],
    inventoryProducts: state.inventoryProducts ?? [],
  };
}

/** One stock read + open-order shipping need for kitchen widgets (avoids duplicate loadStockMaps / getOpenOrdersSlice). */
export async function getKitchenWidgetInventoryContext(
  userId: number,
  catalogBundle: KitchenCatalogBundle,
): Promise<{
  stockSnapshot: Pick<KitchenInventorySlice, 'giftBoxes' | 'finished'>;
  shippingInventory: Array<{ boxId: string; label: string; quantity: number; needed: number }>;
}> {
  const { catalog } = catalogBundle;
  await ensureSeed(userId, catalog);
  const fulfillments = await loadFulfillments(userId);
  const [stock, openResult] = await Promise.all([
    loadStockMaps(userId, catalog),
    loadOpenOrders(userId, fulfillments, catalog),
  ]);
  const emptyDemand: KitchenState['demand'] = {
    giftBoxes: {},
    finished: {},
    wedding: {},
    raw: {},
    shippingBoxes: Object.fromEntries(
      NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => [slot.id, 0]),
    ) as Record<string, number>,
    airColumnCaps: Object.fromEntries(
      NESTIEE_AIR_COLUMN_CAP_SLOTS.map((slot) => [slot.id, 0]),
    ) as Record<string, number>,
  };
  const built = buildInventoryRows(catalog, stock, emptyDemand);
  const shippingInventory = NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => ({
    boxId: slot.id,
    label: shippingBoxDisplayLabel(slot),
    quantity: stock.shippingBoxes[slot.id] || 0,
    needed: openResult.shippingDemand[slot.id] || 0,
  }));
  return {
    stockSnapshot: { giftBoxes: built.giftBoxes, finished: built.finished },
    shippingInventory,
  };
}

/** On-hand gift boxes + finished bottles only (no open-order scan). */
export async function getKitchenStockSnapshot(
  userId: number,
  catalogBundle?: KitchenCatalogBundle,
): Promise<Pick<KitchenInventorySlice, 'giftBoxes' | 'finished'>> {
  const { catalog } = catalogBundle ?? await loadKitchenCatalog(userId);
  await ensureSeed(userId, catalog);
  const stock = await loadStockMaps(userId, catalog);
  const emptyDemand: KitchenState['demand'] = {
    giftBoxes: {},
    finished: {},
    wedding: {},
    raw: {},
    shippingBoxes: Object.fromEntries(
      NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => [slot.id, 0]),
    ) as Record<string, number>,
    airColumnCaps: Object.fromEntries(
      NESTIEE_AIR_COLUMN_CAP_SLOTS.map((slot) => [slot.id, 0]),
    ) as Record<string, number>,
  };
  const built = buildInventoryRows(catalog, stock, emptyDemand);
  return { giftBoxes: built.giftBoxes, finished: built.finished };
}

/** Load on-hand stock quantities merged with current open-order demand. */
export async function getInventorySlice(
  userId: number,
  dateOpts: KitchenInventoryDateOpts = {},
  catalogBundle?: KitchenCatalogBundle,
): Promise<KitchenInventorySlice> {
  const bundle = catalogBundle ?? await loadKitchenCatalog(userId);
  const { catalog, formulas } = bundle;
  await ensureSeed(userId, catalog);

  const giftBoxTypes = catalog.giftBoxTypes.map((g) => ({
    id: g.id,
    qtyKey: g.qtyKey,
    active: g.active,
  }));

  const fulfillments = await loadFulfillments(userId);
  const [stock, unfinishedRaw, packagingOrders, openOrderSlice, inventoryProducts] = await Promise.all([
    loadStockMaps(userId, catalog),
    loadUnfinishedPrepRawDemand(userId, formulas),
    loadNestieeOrdersForPackagingStats(userId),
    loadOpenOrders(userId, fulfillments, catalog),
    loadInventoryProducts(userId),
  ]);
  const { orders: openOrders, shippingDemand, airColumnCapDemand } = openOrderSlice;
  const demand = computeDemand(openOrders, formulas.giftBoxBoms, shippingDemand, airColumnCapDemand);
  demand.raw = unfinishedRaw;

  const neededSummary = summarizeNestieeAirColumnCapsNeeded(packagingOrders, giftBoxTypes, dateOpts);
  const usedSummary = summarizeNestieeUsedAirColumnCaps(packagingOrders, giftBoxTypes, dateOpts);
  for (const slot of NESTIEE_AIR_COLUMN_CAP_SLOTS) {
    const neededRow = neededSummary.caps.find((c) => c.id === slot.id);
    demand.airColumnCaps[slot.id] = neededRow?.qty || 0;
  }
  const airColumnCapUsed: Record<string, number> = {};
  for (const slot of NESTIEE_AIR_COLUMN_CAP_SLOTS) {
    airColumnCapUsed[slot.id] = usedSummary.caps.find((c) => c.id === slot.id)?.qty || 0;
  }

  return {
    demand,
    inventoryProducts,
    ...buildInventoryRows(catalog, stock, demand, airColumnCapUsed),
  };
}

export type KitchenOrdersSlice = Pick<KitchenState, 'openOrders' | 'demand'>;

/** Load Nestiee / 回禮 open orders and derived demand. */
export async function getOpenOrdersSlice(
  userId: number,
  catalogBundle?: KitchenCatalogBundle,
): Promise<KitchenOrdersSlice> {
  const { catalog, formulas } = catalogBundle ?? await loadKitchenCatalog(userId);
  await ensureSeed(userId, catalog);

  const [fulfillments, unfinishedRaw] = await Promise.all([
    loadFulfillments(userId),
    loadUnfinishedPrepRawDemand(userId, formulas),
  ]);
  const { orders: openOrders, shippingDemand, airColumnCapDemand } = await loadOpenOrders(
    userId,
    fulfillments,
    catalog,
  );
  const demand = computeDemand(openOrders, formulas.giftBoxBoms, shippingDemand, airColumnCapDemand);
  demand.raw = unfinishedRaw;

  return { openOrders, demand };
}

const holidayModeCache = new Map<number, boolean>();

export async function getState(userId: number, opts?: GetStateOptions): Promise<KitchenState> {
  const includeMovements = opts?.includeMovements !== false;
  const includeInventory = opts?.includeInventory !== false;
  const includeOrders = opts?.includeOrders !== false;
  const includePrepRawDemand = opts?.includePrepRawDemand ?? includeInventory;

  const { catalog, formulas } = opts?.catalogBundle ?? await loadKitchenCatalog(userId);
  await ensureSeed(userId, catalog);

  const fulfillmentsPromise = includeOrders
    ? loadFulfillments(userId)
    : Promise.resolve(new Map<string, number>());
  const openOrdersPromise = includeOrders
    ? fulfillmentsPromise.then((fulfillments) => loadOpenOrders(userId, fulfillments, catalog))
    : Promise.resolve({
        orders: [] as KitchenOpenOrder[],
        shippingDemand: Object.fromEntries(
          NESTIEE_SHIPPING_BOX_SLOTS.map((slot) => [slot.id, 0])
        ) as Record<string, number>,
        airColumnCapDemand: Object.fromEntries(
          NESTIEE_AIR_COLUMN_CAP_SLOTS.map((slot) => [slot.id, 0])
        ) as Record<string, number>,
      });
  const independentPromise = Promise.all([
    includeInventory ? loadStockMaps(userId, catalog) : Promise.resolve(EMPTY_STOCK),
    includeMovements ? loadKitchenMovements(userId) : Promise.resolve([] as KitchenMovement[]),
    includePrepRawDemand
      ? loadUnfinishedPrepRawDemand(userId, formulas)
      : Promise.resolve({} as Record<string, number>),
    getHolidayModeCached(userId),
    includeInventory ? loadInventoryProducts(userId) : Promise.resolve([] as InventoryProductRow[]),
  ]);

  const [openOrdersResult, [stock, movements, unfinishedRaw, holidayMode, inventoryProducts]] = await Promise.all([
    openOrdersPromise,
    independentPromise,
  ]);
  const { orders: openOrders, shippingDemand, airColumnCapDemand } = openOrdersResult;

  const demand = computeDemand(openOrders, formulas.giftBoxBoms, shippingDemand, airColumnCapDemand);
  demand.raw = unfinishedRaw;

  const { giftBoxes, finished, raw, shippingBoxes, airColumnCaps } = buildInventoryRows(
    catalog,
    stock,
    demand,
  );

  return {
    giftBoxes,
    finished,
    raw,
    shippingBoxes,
    inventoryProducts,
    airColumnCaps,
    demand,
    openOrders,
    movements,
    isAdmin: Boolean(opts?.isAdmin),
    holidayMode,
    catalog,
    formulas,
  };
}

/**
 * Fresh inventory + open-order demand after kitchen mutations.
 * Skips movement history unless includeMovements (e.g. void) — client preserves cached movements.
 */
export async function getKitchenMutationState(
  userId: number,
  opts: {
    isAdmin?: boolean;
    catalogBundle?: KitchenCatalogBundle;
    includeMovements?: boolean;
  } = {},
): Promise<KitchenState> {
  const bundle = opts.catalogBundle ?? await loadKitchenCatalog(userId);
  return getState(userId, {
    isAdmin: opts.isAdmin,
    catalogBundle: bundle,
    includeMovements: opts.includeMovements ?? false,
    includeInventory: true,
    includeOrders: true,
    includePrepRawDemand: true,
  });
}

async function getHolidayMode(userId: number): Promise<boolean> {
  await db
    .prepare(
      `INSERT OR IGNORE INTO kitchen_settings (user_id, holiday_mode) VALUES (?, 0)`
    )
    .run(userId);
  const row = (await db
    .prepare('SELECT holiday_mode FROM kitchen_settings WHERE user_id = ?')
    .get(userId)) as { holiday_mode: number } | undefined;
  return Boolean(row?.holiday_mode);
}

async function getHolidayModeCached(userId: number): Promise<boolean> {
  const hit = holidayModeCache.get(userId);
  if (hit !== undefined) return hit;
  const mode = await getHolidayMode(userId);
  holidayModeCache.set(userId, mode);
  return mode;
}

export function invalidateKitchenHolidayModeCache(userId?: number) {
  if (userId == null) holidayModeCache.clear();
  else holidayModeCache.delete(userId);
}

export async function setHolidayMode(
  ownerId: number,
  isAdmin: boolean,
  holidayMode: boolean
): Promise<{ error?: string; state?: KitchenState }> {
  if (!isAdmin) return { error: 'Only admin can toggle holiday mode' };
  await db
    .prepare(
      `INSERT INTO kitchen_settings (user_id, holiday_mode, updated_at)
       VALUES (?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET
         holiday_mode = excluded.holiday_mode,
         updated_at = datetime('now')`
    )
    .run(ownerId, holidayMode ? 1 : 0);
  invalidateKitchenHolidayModeCache(ownerId);
  return { state: await getKitchenMutationState(ownerId, { isAdmin: true }) };
}

async function applyDeltas(userId: number, deltas: MovementDeltas, catalog: KitchenCatalog) {
  for (const g of deltas.giftBoxDeltas) {
    await ensureGiftRow(userId, g.boxType);
    await db
      .prepare('UPDATE kitchen_gift_boxes SET quantity = quantity + ? WHERE user_id = ? AND box_type = ?')
      .run(g.delta, userId, g.boxType);
  }
  for (const f of deltas.finishedDeltas) {
    await ensureFinishedRow(userId, f.sku);
    await db
      .prepare('UPDATE kitchen_finished SET quantity = quantity + ? WHERE user_id = ? AND sku = ?')
      .run(f.delta, userId, f.sku);
  }
  for (const w of deltas.weddingDeltas ?? []) {
    await ensureFinishedRow(userId, w.sku);
    await db
      .prepare('UPDATE kitchen_finished SET wedding_quantity = wedding_quantity + ? WHERE user_id = ? AND sku = ?')
      .run(w.delta, userId, w.sku);
  }
  for (const r of deltas.rawDeltas) {
    const def = catalog.rawMaterials.find((m) => m.name === r.name);
    const unit = def?.unit || 'g';
    await ensureRawRow(userId, r.name, unit);
    const cur = (await db
      .prepare('SELECT total_stock FROM kitchen_raw WHERE user_id = ? AND name = ?')
      .get(userId, r.name)) as { total_stock: number } | undefined;
    const next = roundRawQty((Number(cur?.total_stock) || 0) + r.delta, unit);
    await db
      .prepare('UPDATE kitchen_raw SET total_stock = ? WHERE user_id = ? AND name = ?')
      .run(next, userId, r.name);
  }
  for (const ful of deltas.fulfillments) {
    if (ful.qty === 0) continue;
    await db
      .prepare(
        `INSERT INTO kitchen_order_fulfillments (user_id, order_id, need_key, fulfilled_qty, updated_at)
         VALUES (?, ?, ?, GREATEST(0, ?), to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'))
         ON CONFLICT (user_id, order_id, need_key) DO UPDATE SET
           fulfilled_qty = GREATEST(0, kitchen_order_fulfillments.fulfilled_qty + ?),
           updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')`
      )
      .run(userId, ful.orderId, ful.needKey, ful.qty, ful.qty);
  }
}

async function insertMovement(
  userId: number,
  actorId: number,
  action: KitchenAction,
  details: Record<string, unknown> & { summary: string; deltas: MovementDeltas },
  orderId: number | null
): Promise<number> {
  const res = await db
    .prepare(
      `INSERT INTO kitchen_movements (user_id, action, details_json, order_id, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, datetime('now'))`
    )
    .run(userId, action, JSON.stringify(details), orderId, actorId);
  return Number(res.lastInsertRowid);
}

function giftBoxLabel(boxType: string, catalog: KitchenCatalog): string {
  return catalog.giftBoxTypes.find((g) => g.id === boxType)?.label || boxType;
}

function skuLabel(sku: string, catalog: KitchenCatalog): string {
  return finishedSkuLabelFromCatalog(sku, catalog) || finishedSkuLabel(sku);
}

export async function makeGiftBox(
  ownerId: number,
  actorId: number,
  input: {
    boxType: string;
    quantity: number;
    consumeOverrides?: Record<string, number>;
    birdNestType?: BirdNestType;
  }
): Promise<{
  error?: string;
  state?: KitchenState;
  finished_shortfalls?: { capacity: string; qtys: { osmanthus: number; red_date: number; rock_sugar: number } }[];
}> {
  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog, formulas } = bundle;
  await ensureSeed(ownerId, catalog);
  const boxType = input.boxType;
  if (!catalog.giftBoxTypes.some((g) => g.id === boxType && g.active)) {
    return { error: 'Invalid gift box type' };
  }
  const qty = Math.max(1, Math.floor(Number(input.quantity) || 0));
  if (!qty) return { error: 'Quantity must be at least 1' };
  const birdNestType = parseBirdNestType(input.birdNestType);

  const defaults = expandGiftBoxBom(boxType, qty, formulas.giftBoxBoms);
  const resolved = applyBomQtyOverrides(defaults, input.consumeOverrides);
  if (resolved.error) return { error: resolved.error };
  const lines = resolved.lines;
  const stock = await loadStockMaps(ownerId, catalog);

  const finishedShort: string[] = [];
  const rawShort: string[] = [];
  for (const line of lines) {
    if (line.kind === 'finished') {
      if ((stock.finished[line.sku] || 0) < line.qty) {
        finishedShort.push(
          `存貨不足：${skuLabel(line.sku, catalog)}（需要 ${line.qty}，現有 ${stock.finished[line.sku] || 0}）`
        );
      }
    } else {
      const stockName = resolveRawStockName(line.name, birdNestType);
      if ((stock.raw[stockName] || 0) < line.qty) {
        rawShort.push(
          `原料不足：${bomRawDisplayLabel(line.name, birdNestType)}（需要 ${line.qty}，現有 ${stock.raw[stockName] || 0}）`
        );
      }
    }
  }

  if (finishedShort.length || rawShort.length) {
    const finished_shortfalls = finishedShort.length
      ? finishedShortfallsByCapacity(lines, stock.finished)
      : [];
    const error = [...finishedShort, ...rawShort].join('；');
    return { error, finished_shortfalls };
  }

  // Packaging only: bottles/raw → gift box stock (orders allocate from gift boxes separately).
  const deltas: MovementDeltas = {
    giftBoxDeltas: [{ boxType, delta: qty }],
    finishedDeltas: lines
      .filter((l): l is { kind: 'finished'; sku: string; qty: number } => l.kind === 'finished')
      .map((l) => ({ sku: l.sku, delta: -l.qty })),
    rawDeltas: lines
      .filter((l): l is { kind: 'raw'; name: string; qty: number } => l.kind === 'raw')
      .map((l) => ({ name: resolveRawStockName(l.name, birdNestType), delta: -l.qty })),
    fulfillments: [],
  };

  const summaryParts = [`+${qty} ${giftBoxLabel(boxType, catalog)}`];
  for (const l of lines) {
    summaryParts.push(
      l.kind === 'finished'
        ? `−${l.qty} ${skuLabel(l.sku, catalog)}`
        : `−${l.qty} ${bomRawDisplayLabel(l.name, birdNestType)}`
    );
  }

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(
      ownerId,
      actorId,
      'make_gift_box',
      { summary: summaryParts.join('\n'), deltas, boxType, quantity: qty, birdNestType },
      null
    );
  });

  return { state: await getKitchenMutationState(ownerId, { catalogBundle: bundle }) };
}

/** Allocate already-packaged gift boxes to a Nestiee order (does not touch unfinished bottles). */
export async function allocateGiftBox(
  ownerId: number,
  actorId: number,
  input: { boxType: string; quantity: number; orderId: number }
): Promise<{ error?: string; state?: KitchenState }> {
  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const boxType = input.boxType;
  if (!catalog.giftBoxTypes.some((g) => g.id === boxType)) {
    return { error: 'Invalid gift box type' };
  }
  const qty = Math.max(1, Math.floor(Number(input.quantity) || 0));
  if (!qty) return { error: 'Quantity must be at least 1' };

  const orderId = Number(input.orderId);
  if (!orderId) return { error: 'orderId required' };

  const order = (await db
    .prepare('SELECT id, po_number, order_type, fields_json FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, ownerId)) as OrderRow | undefined;
  if (!order) return { error: 'Order not found' };

  const fields = orderFieldsFromRow(order);
  if (orderTypeFromFields(fields) !== NESTIEE_ORDER_TYPE) {
    return { error: 'Order is not a Nestiee order' };
  }

  const fulfillments = await loadFulfillments(ownerId);
  const needs = nestieeNeeds(order, fields, fulfillments, catalog.giftBoxTypes);
  const needKey = giftNeedKey(boxType);
  const line = needs.find((n) => n.needKey === needKey);
  if (!line || line.remaining <= 0) return { error: '此禮盒類型無需再分配' };
  if (qty > line.remaining) {
    return { error: `超過剩餘需要（最多 ${line.remaining}）` };
  }

  const deltas: MovementDeltas = {
    giftBoxDeltas: [{ boxType, delta: -qty }],
    finishedDeltas: [],
    rawDeltas: [],
    fulfillments: [{ orderId, needKey, qty }],
  };

  const summary = [
    `PO# ${order.po_number || orderId}`,
    `−${giftBoxLabel(boxType, catalog)} ${qty}`,
  ].join('\n');

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(
      ownerId,
      actorId,
      'allocate_gift_box',
      { summary, deltas, boxType, quantity: qty },
      orderId
    );
  });

  return { state: await getKitchenMutationState(ownerId, { catalogBundle: bundle }) };
}

export async function makeReturnGift(
  _ownerId: number,
  _actorId: number,
  _input: { orderId: number; lines?: { needKey: string; qty: number }[] }
): Promise<{ error?: string; state?: KitchenState }> {
  return { error: '手動包裝回禮已停用。婚禮回禮只在包裝完成時扣除。' };
}

export type AllocateRemainingResult =
  | { ok: true; allocated: boolean; summary?: string }
  | { ok: false; shortages: KitchenShortage[] };

export type KitchenShipTransitionAllocResult = AllocateRemainingResult & {
  triggered: boolean;
};

/** Run gift-box / bottle auto-allocation when status crosses into shipped. */
export async function tryAllocateKitchenOnShipTransition(
  ownerId: number,
  actorId: number,
  orderId: number,
  before: { status: string; fields: Record<string, unknown> },
  after: { status: string; fields: Record<string, unknown> },
): Promise<KitchenShipTransitionAllocResult> {
  const wasShipped = isOrderShipped({ status: before.status, fields: before.fields });
  const willBeShipped = isOrderShipped({ status: after.status, fields: after.fields });
  if (wasShipped || !willBeShipped) {
    return { ok: true, allocated: false, triggered: false };
  }
  const result = await tryAllocateRemainingForOrder(ownerId, actorId, orderId);
  return { ...result, triggered: true };
}

/**
 * Deduct remaining Nestiee gift boxes / 回禮 bottles for an order.
 * No writes when stock is short. No-op for other order types or fully allocated orders.
 */
export async function tryAllocateRemainingForOrder(
  ownerId: number,
  actorId: number,
  orderId: number,
): Promise<AllocateRemainingResult> {
  const { catalog } = await loadKitchenCatalog(ownerId);
  await ensureSeed(ownerId, catalog);

  const order = (await db
    .prepare('SELECT id, po_number, order_type, fields_json FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, ownerId)) as OrderRow | undefined;
  if (!order) return { ok: true, allocated: false };

  const fields = orderFieldsFromRow(order);
  const ot = orderTypeFromFields(fields) || '';
  // 回禮 ship no longer deducts 成品樽. Wedding bottles leave 婚禮回禮 at 包裝完成.
  if (ot === WEDDING_GIFT_ORDER_TYPE) return { ok: true, allocated: false };
  const fulfillments = await loadFulfillments(ownerId);
  await ensureKitchenDeductionRules(ownerId);
  const rules = (await listDeductionRules(ownerId)).filter(
    (rule) => rule.active && rule.trigger === 'on_ship' && rule.order_type === ot,
  );
  if (rules.length === 0) return { ok: true, allocated: false };

  const giftNeeds = nestieeNeeds(order, fields, fulfillments, catalog.giftBoxTypes).map((need) => ({
    needKey: need.needKey,
    remaining: need.remaining,
    label: giftBoxLabel(need.needKey.startsWith('gift:') ? need.needKey.slice(5) : need.label, catalog),
  }));
  const bottleNeeds = returnGiftNeeds(order, fields, fulfillments, catalog).map((need) => ({
    needKey: need.needKey,
    remaining: need.remaining,
    label: need.needKey.startsWith('bottle:') ? skuLabel(need.needKey.slice(7), catalog) : need.label,
  }));
  const fulfilledByKey: Record<string, number> = {};
  for (const [key, qty] of Array.from(fulfillments.entries())) {
    if (key.startsWith(`${orderId}::`)) fulfilledByKey[key.slice(`${orderId}::`.length)] = qty;
  }
  const planned = planShipDeductions({ rules, giftNeeds, bottleNeeds, fulfilledByKey });
  if (planned.length === 0) return { ok: true, allocated: false };

  const stock = await loadStockMaps(ownerId, catalog);
  const blocking = planned
    .filter((line) => line.shortagePolicy === 'block')
    .map((line) => ({ needKey: line.needKey, remaining: line.stockQty, label: line.label }));
  const shortages = kitchenShortagesFromNeeds(blocking, stock);
  if (shortages.length > 0) return { ok: false, shortages };

  const giftBoxDeltas: MovementDeltas['giftBoxDeltas'] = [];
  const finishedDeltas: MovementDeltas['finishedDeltas'] = [];
  const rawDeltas: MovementDeltas['rawDeltas'] = [];
  const fulRows: MovementDeltas['fulfillments'] = [];
  const summaryLines = [`PO# ${order.po_number || orderId}`, 'auto-allocated on ship'];
  for (const line of planned) {
    summaryLines.push(`−${line.label} ${line.stockQty}`);
    fulRows.push({ orderId, needKey: line.needKey, qty: line.fulfillQty });
    if (line.kind === 'gift_box') giftBoxDeltas.push({ boxType: line.materialKey, delta: -line.stockQty });
    else if (line.kind === 'finished') finishedDeltas.push({ sku: line.materialKey, delta: -line.stockQty });
  }

  if (fulRows.length === 0) return { ok: true, allocated: false };

  const deltas: MovementDeltas = {
    giftBoxDeltas,
    finishedDeltas,
    rawDeltas,
    fulfillments: fulRows,
  };
  const summary = summaryLines.join('\n');
  const action: KitchenAction = finishedDeltas.length > 0 && giftBoxDeltas.length === 0
    ? 'make_return_gift'
    : 'allocate_gift_box';

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(ownerId, actorId, action, { summary, deltas }, orderId);
  });

  return { ok: true, allocated: true, summary };
}

function plannedToDeltas(orderId: number, planned: PlannedDeduction[]): MovementDeltas {
  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    rawDeltas: [],
    fulfillments: [],
  };
  for (const line of planned) {
    deltas.fulfillments.push({ orderId, needKey: line.needKey, qty: line.fulfillQty });
    if (line.kind === 'gift_box') deltas.giftBoxDeltas.push({ boxType: line.materialKey, delta: -line.stockQty });
    else if (line.kind === 'finished') deltas.finishedDeltas.push({ sku: line.materialKey, delta: -line.stockQty });
    else deltas.rawDeltas.push({ name: line.materialKey, delta: -line.stockQty });
  }
  return deltas;
}

/**
 * Extra deduction rules that fire when stewing completes.
 * Recipe raw is already consumed by the stew formula. These rules are additional
 * and only run for a linked sales order. They do not run when an order is saved.
 */
export async function applyStewCompleteDeductionRules(
  ownerId: number,
  actorId: number,
  input: {
    orderId: number;
    orderType: string;
    stewBottles: number;
    stewGiftBoxes: number;
    prepOrderCode?: string | null;
  },
): Promise<void> {
  await ensureKitchenDeductionRules(ownerId);
  const rules = (await listDeductionRules(ownerId)).filter(
    (rule) => rule.active && rule.trigger === 'on_stew_complete' && rule.order_type === input.orderType,
  );
  if (rules.length === 0) return;
  const fulfillments = await loadFulfillments(ownerId);
  const fulfilledByKey: Record<string, number> = {};
  for (const [key, qty] of Array.from(fulfillments.entries())) {
    if (key.startsWith(`${input.orderId}::`)) fulfilledByKey[key.slice(`${input.orderId}::`.length)] = qty;
  }
  const planned = planStewDeductions({
    rules,
    stewBottles: input.stewBottles,
    stewGiftBoxes: input.stewGiftBoxes,
    fulfilledByKey,
  });
  if (planned.length === 0) return;
  const { catalog } = await loadKitchenCatalog(ownerId);
  const blocking = planned.filter((line) => line.shortagePolicy === 'block');
  for (const line of blocking) {
    const row =
      line.kind === 'gift_box'
        ? ((await db
            .prepare('SELECT quantity AS qty FROM kitchen_gift_boxes WHERE user_id = ? AND box_type = ?')
            .get(ownerId, line.materialKey)) as { qty: number } | undefined)
        : line.kind === 'finished'
          ? ((await db
              .prepare('SELECT quantity AS qty FROM kitchen_finished WHERE user_id = ? AND sku = ?')
              .get(ownerId, line.materialKey)) as { qty: number } | undefined)
          : ((await db
              .prepare('SELECT total_stock AS qty FROM kitchen_raw WHERE user_id = ? AND name = ?')
              .get(ownerId, line.materialKey)) as { qty: number } | undefined);
    const have = Number(row?.qty) || 0;
    if (have < line.stockQty) {
      throw new Error(`Not enough ${line.label} (${line.stockQty} needed, ${have} on hand)`);
    }
  }
  const deltas = plannedToDeltas(input.orderId, planned);
  const summary = [
    input.prepOrderCode || `Order ${input.orderId}`,
    'deduction rule on stew complete',
    ...planned.map((line) => `−${line.label} ${line.stockQty}`),
  ].join('\n');
  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(ownerId, actorId, 'adjust_stock', { summary, deltas }, input.orderId);
  });
}

export type DeductionPreviewLine = {
  when: string;
  material: string;
  quantity: number;
  shortagePolicy: string;
};

/** Read-only. Does not change stock. */
export async function previewOrderDeduction(ownerId: number, orderId: number): Promise<{
  orderId: number;
  orderType: string;
  poNumber: string;
  lines: DeductionPreviewLine[];
} | null> {
  const { catalog } = await loadKitchenCatalog(ownerId);
  const order = (await db
    .prepare('SELECT id, po_number, order_type, fields_json FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId, ownerId)) as OrderRow | undefined;
  if (!order) return null;
  const fields = orderFieldsFromRow(order);
  const ot = orderTypeFromFields(fields) || '';
  const fulfillments = await loadFulfillments(ownerId);
  await ensureKitchenDeductionRules(ownerId);
  const rules = (await listDeductionRules(ownerId)).filter((rule) => rule.active && rule.order_type === ot);
  const giftNeeds = nestieeNeeds(order, fields, fulfillments, catalog.giftBoxTypes).map((need) => ({
    needKey: need.needKey,
    remaining: need.remaining,
    label: need.needKey.startsWith('gift:') ? giftBoxLabel(need.needKey.slice(5), catalog) : need.label,
  }));
  const bottleNeeds = returnGiftNeeds(order, fields, fulfillments, catalog).map((need) => ({
    needKey: need.needKey,
    remaining: need.remaining,
    label: need.needKey.startsWith('bottle:') ? skuLabel(need.needKey.slice(7), catalog) : need.label,
  }));
  const fulfilledByKey: Record<string, number> = {};
  for (const [key, qty] of Array.from(fulfillments.entries())) {
    if (key.startsWith(`${orderId}::`)) fulfilledByKey[key.slice(`${orderId}::`.length)] = qty;
  }
  const ship = planShipDeductions({
    rules: rules.filter((rule) => rule.trigger === 'on_ship'),
    giftNeeds,
    bottleNeeds,
    fulfilledByKey,
  });
  const bottles = bottleNeeds.reduce((sum, need) => sum + Math.max(0, Math.floor(need.remaining)), 0);
  const boxes = giftNeeds.reduce((sum, need) => sum + Math.max(0, Math.floor(need.remaining)), 0);
  const stew = planStewDeductions({
    rules: rules.filter((rule) => rule.trigger === 'on_stew_complete'),
    stewBottles: bottles,
    stewGiftBoxes: boxes,
    fulfilledByKey,
  });
  const lines: DeductionPreviewLine[] = [
    ...ship.map((line) => ({
      when: 'on_ship',
      material: line.label,
      quantity: line.stockQty,
      shortagePolicy: line.shortagePolicy,
    })),
    ...stew.map((line) => ({
      when: 'on_stew_complete',
      material: line.label,
      quantity: line.stockQty,
      shortagePolicy: line.shortagePolicy,
    })),
  ];
  return {
    orderId,
    orderType: ot,
    poNumber: order.po_number?.trim() || '',
    lines,
  };
}

export async function restockRaw(
  ownerId: number,
  actorId: number,
  input: {
    deltas: { name: string; qty: number }[];
  }
): Promise<{ error?: string; state?: KitchenState }> {
  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const allowedRaw = new Set(catalog.rawMaterials.map((m) => m.name));
  const rawDeltas: MovementDeltas['rawDeltas'] = [];
  const summaryParts: string[] = [];

  for (const d of input.deltas || []) {
    if (!allowedRaw.has(d.name)) return { error: `Unknown raw material: ${d.name}` };
    const qty = Number(d.qty);
    if (!Number.isFinite(qty) || qty === 0) continue;
    const unit = catalog.rawMaterials.find((m) => m.name === d.name)?.unit || 'g';
    const rounded = roundRawQty(qty, unit);
    if (rounded === 0) continue;
    rawDeltas.push({ name: d.name, delta: rounded });
    summaryParts.push(`${rounded > 0 ? '+' : ''}${formatRawQty(rounded, unit)} ${d.name}`);
  }
  if (rawDeltas.length === 0) {
    return { error: 'No restock quantities provided' };
  }

  const stock = await loadStockMaps(ownerId, catalog);
  for (const r of rawDeltas) {
    if ((stock.raw[r.name] || 0) + r.delta < 0) {
      return { error: `原料庫存不足：${r.name}` };
    }
  }

  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    rawDeltas,
    fulfillments: [],
  };

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(ownerId, actorId, 'restock_raw', { summary: summaryParts.join('\n'), deltas }, null);
  });

  return { state: await getKitchenMutationState(ownerId, { catalogBundle: bundle }) };
}

/**
 * End-of-shift 備品數量: deduct spare bottles Winnie took from 成品樽 stock.
 * Does not pack gift boxes and does not change gift-box counts.
 */
async function findOrderForSpareNumber(
  orderNumber: string,
): Promise<{ id: number; label: string } | null> {
  const key = orderNumber.trim();
  if (!key) return null;
  const row = (await db
    .prepare(
      `SELECT id, po_number, reference_number, original_order_id
       FROM orders
       WHERE TRIM(COALESCE(po_number, '')) = ?
          OR TRIM(COALESCE(reference_number, '')) = ?
          OR TRIM(COALESCE(original_order_id, '')) = ?
       ORDER BY id DESC
       LIMIT 1`,
    )
    .get(key, key, key)) as
    | { id: number; po_number: string | null; reference_number: string | null; original_order_id: string | null }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    label: row.po_number?.trim() || row.original_order_id?.trim() || row.reference_number?.trim() || key,
  };
}

export async function recordSpareTaken(
  ownerId: number,
  actorId: number,
  input: { lines?: unknown; orderNumber?: unknown },
  opts?: { isAdmin?: boolean },
): Promise<{ error?: string; state?: KitchenState }> {
  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const orderNumber = String(input.orderNumber || '').trim();
  if (!orderNumber) return { error: '請輸入訂單號碼' };
  const parsed = parseSpareTakenLines(input.lines, finishedSkusFromCatalog(catalog));
  if (parsed.error) return { error: parsed.error };
  const matched = await findOrderForSpareNumber(orderNumber);

  const stock = await loadStockMaps(ownerId, catalog);
  const finishedDeltas: MovementDeltas['finishedDeltas'] = [];
  const summaryParts: string[] = [`訂單 ${matched?.label || orderNumber}`];
  for (const line of parsed.lines) {
    const have = stock.finished[line.sku] || 0;
    if (have < line.qty) {
      return {
        error: `存貨不足：${skuLabel(line.sku, catalog)}（需要 ${line.qty}，現有 ${have}）`,
      };
    }
    finishedDeltas.push({ sku: line.sku, delta: -line.qty });
    summaryParts.push(`−${line.qty} ${skuLabel(line.sku, catalog)}`);
    stock.finished[line.sku] = have - line.qty;
  }

  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas,
    rawDeltas: [],
    fulfillments: [],
  };

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(
      ownerId,
      actorId,
      'take_spare',
      { summary: summaryParts.join('\n'), deltas, orderNumber: matched?.label || orderNumber },
      matched?.id ?? null,
    );
  });

  return {
    state: await getKitchenMutationState(ownerId, {
      isAdmin: opts?.isAdmin,
      catalogBundle: bundle,
    }),
  };
}

const EMPTY_MOVEMENT_DELTAS: MovementDeltas = {
  giftBoxDeltas: [],
  finishedDeltas: [],
  rawDeltas: [],
  fulfillments: [],
};

/**
 * Record 瑕疵品 bottles pulled out of finished stock.
 * Shared kitchen_movements rows so every kitchen user can see the totals.
 * Does not change 存貨 quantities.
 */
export async function recordDefectiveBottles(
  ownerId: number,
  actorId: number,
  input: { lines?: unknown },
  opts?: { isAdmin?: boolean },
): Promise<{ error?: string; state?: KitchenState }> {
  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const parsed = parseDefectiveBottleLines(input.lines, finishedSkusFromCatalog(catalog));
  if (parsed.error) return { error: parsed.error };

  const summaryParts = parsed.lines.map(
    (line) => `${line.qty} ${skuLabel(line.sku, catalog)}`,
  );

  await insertMovement(
    ownerId,
    actorId,
    'record_defective',
    {
      summary: summaryParts.join('\n'),
      deltas: EMPTY_MOVEMENT_DELTAS,
      lines: parsed.lines,
    },
    null,
  );

  return {
    state: await getKitchenMutationState(ownerId, {
      isAdmin: opts?.isAdmin,
      catalogBundle: bundle,
    }),
  };
}

/** Non-voided 瑕疵品 totals keyed by 燕窩生產排程 product label. */
export async function loadDefectiveBottlesByScheduleProduct(
  ownerId: number,
): Promise<Record<string, number>> {
  const rows = (await db
    .prepare(
      `SELECT details_json FROM kitchen_movements
       WHERE user_id = ? AND action = 'record_defective' AND voided_at IS NULL`,
    )
    .all(ownerId)) as { details_json: string }[];

  const lines: { sku: string; qty: number }[] = [];
  for (const row of rows) {
    try {
      const details = JSON.parse(row.details_json || '{}') as {
        lines?: Array<{ sku?: unknown; qty?: unknown }>;
      };
      if (!Array.isArray(details.lines)) continue;
      for (const line of details.lines) {
        const sku = String(line?.sku || '').trim();
        const qty = Math.floor(Number(line?.qty));
        if (!sku || !Number.isFinite(qty) || qty <= 0) continue;
        lines.push({ sku, qty });
      }
    } catch {
      /* skip corrupt movement */
    }
  }
  return sumDefectiveBottlesByScheduleProduct(lines);
}

const WEDDING_PACKED_FULFILL_KEY = 'wedding_packed';
const WEDDING_PACKED_BASELINE_KEY = 'kitchen_wedding_packed_baseline_v1';

/**
 * Go-live baseline: wedding orders already at 包裝完成 or later are marked handled
 * without changing 婚禮回禮 stock. Must run before a sync writes a new packed status.
 */
export async function ensureWeddingPackedGoLiveBaseline(): Promise<{ marked: number; alreadyDone: boolean }> {
  const done = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(WEDDING_PACKED_BASELINE_KEY);
  if (done) return { marked: 0, alreadyDone: true };

  const kitchenOwnerId = await resolveKitchenOwnerUserId();
  const rows = (await db
    .prepare(
      `SELECT id, status, order_type, fields_json
       FROM orders
       WHERE order_type = ?
          OR COALESCE(fields_json::jsonb->>'order_type', '') = ?`,
    )
    .all(WEDDING_GIFT_ORDER_TYPE, WEDDING_GIFT_ORDER_TYPE)) as Array<
    OrderRow & { status: string | null }
  >;

  let marked = 0;
  await db.transaction(async () => {
    const again = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(WEDDING_PACKED_BASELINE_KEY);
    if (again) return;
    for (const row of rows) {
      const fields = orderFieldsFromRow(row);
      if (orderTypeFromFields(fields) !== WEDDING_GIFT_ORDER_TYPE) continue;
      if (!weddingStatusReachedPacked(row.status)) continue;
      await db
        .prepare(
          `INSERT INTO kitchen_order_fulfillments (user_id, order_id, need_key, fulfilled_qty, updated_at)
           VALUES (?, ?, ?, 1, to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'))
           ON CONFLICT (user_id, order_id, need_key) DO NOTHING`,
        )
        .run(kitchenOwnerId, row.id, WEDDING_PACKED_FULFILL_KEY);
      marked += 1;
    }
    await db.prepare('INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING').run(WEDDING_PACKED_BASELINE_KEY);
  });
  return { marked, alreadyDone: false };
}

/**
 * Deduct 回禮 bottle qty from 婚禮回禮 once the order reaches 包裝完成.
 * Uses actual flavor qty when set, otherwise client qty, and the order bottle capacity.
 * Missing capacity or zero qty is skipped — no guessed deduction.
 */
export async function tryDeductWeddingReturnOnPacked(
  ownerId: number,
  actorId: number,
  orderId: number,
  status: string,
): Promise<{ deducted: boolean; skipped?: string; summary?: string }> {
  if (!weddingStatusReachedPacked(status)) return { deducted: false, skipped: 'status' };
  await ensureWeddingPackedGoLiveBaseline();
  const kitchenOwnerId = await resolveKitchenOwnerUserId();
  const { catalog } = await loadKitchenCatalog(kitchenOwnerId);
  await ensureSeed(kitchenOwnerId, catalog);

  const order = (await db
    .prepare('SELECT id, po_number, order_type, fields_json, status FROM orders WHERE id = ?')
    .get(orderId)) as (OrderRow & { status: string | null }) | undefined;
  if (!order) return { deducted: false, skipped: 'missing-order' };
  const fields = orderFieldsFromRow(order);
  if (orderTypeFromFields(fields) !== WEDDING_GIFT_ORDER_TYPE) {
    return { deducted: false, skipped: 'not-wedding' };
  }

  const fulfillments = await loadFulfillments(kitchenOwnerId);
  if ((fulfillments.get(`${orderId}::${WEDDING_PACKED_FULFILL_KEY}`) || 0) > 0) {
    return { deducted: false, skipped: 'already-deducted' };
  }

  const needs = returnGiftNeeds(order, fields, new Map(), catalog);
  if (needs.length === 0) {
    return { deducted: false, skipped: 'quantity-unknown' };
  }

  const weddingDeltas = needs.map((need) => ({
    sku: need.needKey.slice('bottle:'.length),
    delta: -need.required,
  }));
  const summary = [
    `PO# ${order.po_number || orderId}`,
    '婚禮回禮 包裝完成',
    ...needs.map((need) => `−${skuLabel(need.needKey.slice(7), catalog)} ${need.required}`),
  ].join('\n');
  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    weddingDeltas,
    rawDeltas: [],
    fulfillments: [
      { orderId, needKey: WEDDING_PACKED_FULFILL_KEY, qty: 1 },
      ...needs.map((need) => ({ orderId, needKey: need.needKey, qty: need.required })),
    ],
  };

  await db.transaction(async () => {
    await applyDeltas(kitchenOwnerId, deltas, catalog);
    await insertMovement(
      kitchenOwnerId,
      actorId,
      'wedding_packed',
      { summary, deltas },
      orderId,
    );
  });
  return { deducted: true, summary };
}

/** Set absolute stock for raw / finished / wedding / gift box / shipping box. */
export async function adjustStock(
  ownerId: number,
  actorId: number,
  canAdjust: boolean,
  input: {
    kind: 'raw' | 'finished' | 'wedding_finished' | 'gift_box' | 'shipping_box' | 'air_column_cap';
    key: string;
    quantity: number;
  }
): Promise<{ error?: string; state?: KitchenState }> {
  if (!canAdjust) return { error: 'No permission to adjust stock' };
  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const kind = input.kind;
  const key = String(input.key || '').trim();
  if (!key) return { error: 'key required' };

  const stock = await loadStockMaps(ownerId, catalog);
  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    weddingDeltas: [],
    rawDeltas: [],
    fulfillments: [],
  };

  let from = 0;
  let to = 0;
  let summary = '';

  if (kind === 'raw') {
    const def = catalog.rawMaterials.find((m) => m.name === key);
    if (!def) return { error: `Unknown raw material: ${key}` };
    const unit = def.unit || 'g';
    from = stock.raw[key] || 0;
    to = roundRawQty(Number(input.quantity), unit);
    if (!Number.isFinite(Number(input.quantity)) || to < 0) return { error: 'Quantity must be ≥ 0' };
    const delta = roundRawQty(to - from, unit);
    if (delta === 0) return { error: 'No change' };
    deltas.rawDeltas.push({ name: key, delta });
    summary = `${key}: ${formatRawQty(from, unit)} → ${formatRawQty(to, unit)}`;
  } else if (kind === 'finished') {
    const allowed = new Set(finishedSkusFromCatalog(catalog));
    if (!allowed.has(key)) return { error: `Unknown finished SKU: ${key}` };
    from = stock.finished[key] || 0;
    to = Math.floor(Number(input.quantity));
    if (!Number.isFinite(to) || to < 0) return { error: 'Quantity must be ≥ 0' };
    const delta = to - from;
    if (delta === 0) return { error: 'No change' };
    deltas.finishedDeltas.push({ sku: key, delta });
    summary = `${skuLabel(key, catalog)} 日常庫存: ${from} → ${to}`;
  } else if (kind === 'wedding_finished') {
    const allowed = new Set(finishedSkusFromCatalog(catalog));
    if (!allowed.has(key)) return { error: `Unknown finished SKU: ${key}` };
    from = stock.wedding?.[key] || 0;
    to = Math.floor(Number(input.quantity));
    if (!Number.isFinite(to) || to < 0) return { error: 'Quantity must be ≥ 0' };
    const delta = to - from;
    if (delta === 0) return { error: 'No change' };
    deltas.weddingDeltas = [{ sku: key, delta }];
    summary = `${skuLabel(key, catalog)} 回禮庫存: ${from} → ${to}`;
  } else if (kind === 'gift_box') {
    if (!catalog.giftBoxTypes.some((g) => g.id === key)) return { error: `Unknown gift box: ${key}` };
    from = stock.giftBoxes[key] || 0;
    to = Math.floor(Number(input.quantity));
    if (!Number.isFinite(to) || to < 0) return { error: 'Quantity must be ≥ 0' };
    const delta = to - from;
    if (delta === 0) return { error: 'No change' };
    deltas.giftBoxDeltas.push({ boxType: key, delta });
    summary = `${giftBoxLabel(key, catalog)}: ${from} → ${to}`;
  } else if (kind === 'shipping_box') {
    const slot = NESTIEE_SHIPPING_BOX_SLOTS.find((s) => s.id === key);
    if (!slot) return { error: `Unknown shipping box: ${key}` };
    from = stock.shippingBoxes[key] || 0;
    to = Math.floor(Number(input.quantity));
    if (!Number.isFinite(to) || to < 0) return { error: 'Quantity must be ≥ 0' };
    if (to === from) return { error: 'No change' };
    await ensureShippingBoxRow(ownerId, key);
    await db
      .prepare('UPDATE kitchen_shipping_boxes SET quantity = ? WHERE user_id = ? AND box_id = ?')
      .run(to, ownerId, key);
    summary = `${shippingBoxDisplayLabel(slot)}: ${from} → ${to}`;
    await insertMovement(
      ownerId,
      actorId,
      'adjust_stock',
      { summary, deltas, kind, key, from, to },
      null
    );
    return { state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }) };
  } else if (kind === 'air_column_cap') {
    const slot = NESTIEE_AIR_COLUMN_CAP_SLOTS.find((s) => s.id === key);
    if (!slot) return { error: `Unknown air column cap: ${key}` };
    from = stock.airColumnCaps[key] || 0;
    to = Math.floor(Number(input.quantity));
    if (!Number.isFinite(to) || to < 0) return { error: 'Quantity must be ≥ 0' };
    if (to === from) return { error: 'No change' };
    await ensureAirColumnCapRow(ownerId, key);
    await db
      .prepare('UPDATE kitchen_air_column_caps SET quantity = ? WHERE user_id = ? AND cap_id = ?')
      .run(to, ownerId, key);
    summary = `${slot.label}: ${from} → ${to}`;
    await insertMovement(
      ownerId,
      actorId,
      'adjust_stock',
      { summary, deltas, kind, key, from, to },
      null
    );
    return { state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }) };
  } else {
    return { error: 'Invalid kind' };
  }

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(
      ownerId,
      actorId,
      'adjust_stock',
      { summary, deltas, kind, key, from, to },
      null
    );
  });

  return { state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }) };
}

/**
 * Admin: set absolute stock for the listed shipping outer boxes.
 * Boxes omitted from `updates` are not changed and are not deleted.
 * Need and shortfall are not stored; shortfall stays max(need − stock, 0).
 */
export async function adjustShippingBoxStocks(
  ownerId: number,
  actorId: number,
  canAdjust: boolean,
  updatesInput: unknown,
): Promise<{
  error?: string;
  state?: KitchenState;
  applied?: { boxId: string; from: number; to: number }[];
}> {
  if (!canAdjust) return { error: 'No permission to adjust stock' };
  const parsed = parseShippingBoxStockUpdates(updatesInput);
  if (!parsed.ok) return { error: parsed.error };

  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const stock = await loadStockMaps(ownerId, catalog);

  const applied: { boxId: string; label: string; from: number; to: number }[] = [];
  for (const update of parsed.updates) {
    const from = stock.shippingBoxes[update.boxId] || 0;
    if (from === update.quantity) continue;
    const slot = NESTIEE_SHIPPING_BOX_SLOTS.find((candidate) => candidate.id === update.boxId);
    applied.push({
      boxId: update.boxId,
      label: slot ? shippingBoxDisplayLabel(slot) : update.boxId,
      from,
      to: update.quantity,
    });
  }

  if (applied.length === 0) {
    return {
      state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }),
      applied: [],
    };
  }

  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    rawDeltas: [],
    fulfillments: [],
  };
  const summary = ['物流外箱庫存匯入', ...applied.map((row) => `${row.label}: ${row.from} → ${row.to}`)].join('\n');

  await db.transaction(async () => {
    for (const row of applied) {
      await ensureShippingBoxRow(ownerId, row.boxId);
      await db
        .prepare('UPDATE kitchen_shipping_boxes SET quantity = ? WHERE user_id = ? AND box_id = ?')
        .run(row.to, ownerId, row.boxId);
    }
    await insertMovement(
      ownerId,
      actorId,
      'adjust_stock',
      { summary, deltas, kind: 'shipping_box', updates: applied },
      null,
    );
  });

  return {
    state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }),
    applied: applied.map(({ boxId, from, to }) => ({ boxId, from, to })),
  };
}

/**
 * Update shipping-box stock and create or update other inventory products.
 * Products omitted from the payload are not changed and are not deleted.
 */
export async function applyInventoryProductImport(
  ownerId: number,
  actorId: number,
  canAdjust: boolean,
  input: unknown,
): Promise<{ error?: string; state?: KitchenState; appliedCount?: number }> {
  if (!canAdjust) return { error: 'No permission to adjust stock' };
  const parsed = parseInventoryProductImport(input);
  if (!parsed.ok) return { error: parsed.error };

  const bundle = await loadKitchenCatalog(ownerId);
  const { catalog } = bundle;
  await ensureSeed(ownerId, catalog);
  const [stock, existing] = await Promise.all([
    loadStockMaps(ownerId, catalog),
    loadInventoryProducts(ownerId),
  ]);
  const byId = new Map(existing.map((product) => [product.id, product]));
  const byName = new Map(existing.map((product) => [normalizeShippingBoxToken(product.name), product]));

  for (const update of parsed.payload.productUpdates) {
    if (!byId.has(update.id)) return { error: `Unknown product: ${update.id}` };
  }

  const productUpdates = new Map<number, { id: number; quantity: number; needed: number }>();
  for (const update of parsed.payload.productUpdates) productUpdates.set(update.id, update);
  const productCreates: { name: string; quantity: number; needed: number }[] = [];
  for (const create of parsed.payload.productCreates) {
    const found = byName.get(normalizeShippingBoxToken(create.name));
    if (found) {
      productUpdates.set(found.id, { id: found.id, quantity: create.quantity, needed: create.needed });
    } else {
      productCreates.push(create);
    }
  }

  const shippingChanges = parsed.payload.shippingUpdates.filter(
    (update) => (stock.shippingBoxes[update.boxId] || 0) !== update.quantity,
  );
  const customChanges = Array.from(productUpdates.values()).filter((update) => {
    const current = byId.get(update.id);
    return current != null && (current.quantity !== update.quantity || current.needed !== update.needed);
  });
  if (shippingChanges.length === 0 && customChanges.length === 0 && productCreates.length === 0) {
    return {
      state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }),
      appliedCount: 0,
    };
  }

  const summaryLines = [
    '產品庫存匯入',
    ...shippingChanges.map((row) => {
      const slot = NESTIEE_SHIPPING_BOX_SLOTS.find((candidate) => candidate.id === row.boxId);
      const label = slot ? shippingBoxDisplayLabel(slot) : row.boxId;
      return `${label}: ${stock.shippingBoxes[row.boxId] || 0} → ${row.quantity}`;
    }),
    ...customChanges.map((row) => {
      const current = byId.get(row.id);
      return `${current?.name || row.id}: 庫存 ${current?.quantity ?? 0} → ${row.quantity}，需要 ${current?.needed ?? 0} → ${row.needed}`;
    }),
    ...productCreates.map((row) => `新增 ${row.name}: 庫存 ${row.quantity}，需要 ${row.needed}`),
  ];
  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    rawDeltas: [],
    fulfillments: [],
  };

  await db.transaction(async () => {
    for (const row of shippingChanges) {
      await ensureShippingBoxRow(ownerId, row.boxId);
      await db
        .prepare('UPDATE kitchen_shipping_boxes SET quantity = ? WHERE user_id = ? AND box_id = ?')
        .run(row.quantity, ownerId, row.boxId);
    }
    for (const row of customChanges) {
      await db
        .prepare(
          'UPDATE kitchen_inventory_products SET quantity = ?, needed = ? WHERE user_id = ? AND id = ?',
        )
        .run(row.quantity, row.needed, ownerId, row.id);
    }
    for (const row of productCreates) {
      await db
        .prepare(
          'INSERT INTO kitchen_inventory_products (user_id, name, quantity, needed) VALUES (?, ?, ?, ?)',
        )
        .run(ownerId, row.name, row.quantity, row.needed);
    }
    await insertMovement(
      ownerId,
      actorId,
      'adjust_stock',
      { summary: summaryLines.join('\n'), deltas, kind: 'inventory_product' },
      null,
    );
  });

  return {
    state: await getKitchenMutationState(ownerId, { isAdmin: true, catalogBundle: bundle }),
    appliedCount: shippingChanges.length + customChanges.length + productCreates.length,
  };
}

export async function createInventoryProduct(
  ownerId: number,
  actorId: number,
  canAdjust: boolean,
  input: { name?: unknown; quantity?: unknown; needed?: unknown },
): Promise<{ error?: string; state?: KitchenState }> {
  const name = normalizeInventoryProductName(String(input.name || ''));
  const needed = input.needed == null || input.needed === '' ? 0 : input.needed;
  return applyInventoryProductImport(ownerId, actorId, canAdjust, {
    productCreates: [{ name, quantity: input.quantity ?? 0, needed }],
  });
}

/** Set absolute stock (and optional Need) for one custom inventory product. */
export async function setInventoryProductQuantity(
  ownerId: number,
  actorId: number,
  canAdjust: boolean,
  input: { id?: unknown; quantity?: unknown; needed?: unknown },
): Promise<{ error?: string; state?: KitchenState }> {
  const id = Number(input.id);
  if (!Number.isFinite(id) || id <= 0) return { error: 'Invalid product id' };
  const existing = (await loadInventoryProducts(ownerId)).find((product) => product.id === id);
  if (!existing) return { error: `Unknown product: ${id}` };
  const needed = input.needed == null || input.needed === '' ? existing.needed : input.needed;
  return applyInventoryProductImport(ownerId, actorId, canAdjust, {
    productUpdates: [{ id, quantity: input.quantity, needed }],
  });
}

/** Add finished bottles + consume raw from Kitchen Prep 完成燉製. */
export async function addFinishedFromStewing(
  ownerId: number,
  actorId: number,
  input: {
    finishedDeltas: { sku: string; qty: number }[];
    /** Positive consume amounts (grams / units); stored as negative stock deltas. */
    rawConsume?: { name: string; qty: number }[];
    prepOrderId?: number;
    prepOrderCode?: string;
    remarks?: string | null;
    /** wedding prep yield goes to 婚禮回禮; daily/restock stay on 成品樽. */
    stockBucket?: 'finished' | 'wedding';
  }
): Promise<{ error?: string }> {
  const { catalog } = await loadKitchenCatalog(ownerId);
  await ensureSeed(ownerId, catalog);
  const allowedSku = new Set(finishedSkusFromCatalog(catalog));
  const allowedRaw = new Set(catalog.rawMaterials.map((m) => m.name));
  const finishedDeltas: MovementDeltas['finishedDeltas'] = [];
  const weddingDeltas: NonNullable<MovementDeltas['weddingDeltas']> = [];
  const rawDeltas: MovementDeltas['rawDeltas'] = [];
  const summaryParts: string[] = [];
  const toWedding = input.stockBucket === 'wedding';

  if (input.prepOrderCode?.trim()) {
    summaryParts.push(input.prepOrderCode.trim());
  }
  if (toWedding) summaryParts.push('婚禮回禮');

  for (const d of input.finishedDeltas || []) {
    if (!allowedSku.has(d.sku)) return { error: `Unknown finished SKU: ${d.sku}` };
    const qty = Math.round(Number(d.qty));
    if (!Number.isFinite(qty) || qty <= 0) continue;
    if (toWedding) weddingDeltas.push({ sku: d.sku, delta: qty });
    else finishedDeltas.push({ sku: d.sku, delta: qty });
    summaryParts.push(`+${qty} ${skuLabel(d.sku, catalog)}`);
  }

  for (const d of input.rawConsume || []) {
    if (isUntrackedStewIngredient(d.name)) continue;
    if (!allowedRaw.has(d.name)) return { error: `Unknown raw material: ${d.name}` };
    const qty = Number(d.qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const unit = catalog.rawMaterials.find((m) => m.name === d.name)?.unit || 'g';
    const rounded = roundRawQty(qty, unit);
    if (rounded <= 0) continue;
    rawDeltas.push({ name: d.name, delta: -rounded });
    summaryParts.push(`-${formatRawQty(rounded, unit)}${unit === 'g' ? 'g' : unit} ${d.name}`);
  }

  if (finishedDeltas.length === 0 && weddingDeltas.length === 0 && rawDeltas.length === 0) {
    return { error: 'No finished bottle or raw quantities to apply' };
  }

  if (input.remarks?.trim()) {
    summaryParts.push(`備註: ${input.remarks.trim()}`);
  }

  const deltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas,
    weddingDeltas,
    rawDeltas,
    fulfillments: [],
  };

  await db.transaction(async () => {
    await applyDeltas(ownerId, deltas, catalog);
    await insertMovement(
      ownerId,
      actorId,
      'complete_stew',
      {
        summary: summaryParts.join('\n'),
        deltas,
        prepOrderId: input.prepOrderId ?? null,
        prepOrderCode: input.prepOrderCode || null,
      },
      null
    );
  });

  return {};
}

/** Log Kitchen Prep sheet print — no stock change; history action `print_prep_sheet` (列印材料單). */
export async function logPrepSheetPrint(
  ownerId: number,
  actorId: number,
  actorName: string,
  input: { prepOrderId: number; prepOrderCode: string }
): Promise<{ error?: string }> {
  const { catalog } = await loadKitchenCatalog(ownerId);
  await ensureSeed(ownerId, catalog);
  const code = input.prepOrderCode?.trim() || `PREP#${input.prepOrderId}`;
  const name = actorName?.trim() || '—';
  const emptyDeltas: MovementDeltas = {
    giftBoxDeltas: [],
    finishedDeltas: [],
    rawDeltas: [],
    fulfillments: [],
  };

  await insertMovement(
    ownerId,
    actorId,
    'print_prep_sheet',
    {
      summary: `訂單 ${code}\n用戶 ${name}`,
      deltas: emptyDeltas,
      prepOrderId: input.prepOrderId,
      prepOrderCode: code,
      printedByName: name,
    },
    null
  );

  return {};
}

export async function voidMovement(
  ownerId: number,
  actorId: number,
  movementId: number,
  isAdmin: boolean
): Promise<{ error?: string; state?: KitchenState }> {
  if (!isAdmin) return { error: 'Only admin can void movements' };
  const { catalog } = await loadKitchenCatalog(ownerId);
  await ensureSeed(ownerId, catalog);

  const row = (await db
    .prepare('SELECT * FROM kitchen_movements WHERE id = ? AND user_id = ?')
    .get(movementId, ownerId)) as
    | {
        id: number;
        action: string;
        details_json: string;
        voided_at: string | null;
        voids_movement_id: number | null;
      }
    | undefined;

  if (!row) return { error: 'Movement not found' };
  if (row.voided_at) return { error: 'Already voided' };
  if (row.action === 'void') return { error: 'Cannot void a void record' };

  let details: {
    summary?: string;
    deltas?: MovementDeltas;
    prepOrderId?: number | null;
    prepOrderCode?: string | null;
  };
  try {
    details = JSON.parse(row.details_json || '{}');
  } catch {
    return { error: 'Corrupt movement details' };
  }
  if (!details.deltas) return { error: 'Movement has no reversible deltas' };

  const reversed = reverseMovementDeltas(details.deltas);
  const stock = await loadStockMaps(ownerId, catalog);
  const neg = wouldGoNegative(reversed, stock);
  if (neg) return { error: neg };

  const prepOrderId =
    row.action === 'complete_stew' && details.prepOrderId != null
      ? Number(details.prepOrderId)
      : null;

  // Also refuse fulfillment reverse below zero (applyDeltas uses GREATEST(0,…))
  await db.transaction(async () => {
    await applyDeltas(ownerId, reversed, catalog);
    await db
      .prepare(
        `UPDATE kitchen_movements SET voided_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS'), voided_by = ?
         WHERE id = ?`
      )
      .run(actorId, row.id);

    const voidRes = await db
      .prepare(
        `INSERT INTO kitchen_movements (user_id, action, details_json, order_id, created_by, voids_movement_id, created_at)
         VALUES (?, 'void', ?, NULL, ?, ?, datetime('now'))`
      )
      .run(
        ownerId,
        JSON.stringify({
          summary: details.summary || row.action,
          deltas: reversed,
          voidsMovementId: row.id,
          voidedActionLabel: KITCHEN_ACTION_LABELS[row.action as KitchenAction] || row.action,
        }),
        actorId,
        row.id
      );
    void voidRes;

    if (Number.isFinite(prepOrderId) && prepOrderId! > 0) {
      await db
        .prepare(
          `UPDATE kitchen_prep_orders SET
             status = 'stewing',
             expected_yield = NULL,
             actual_yield = NULL,
             completion_remarks = NULL,
             completion_splits_json = NULL,
             completed_at = NULL,
             completed_by = NULL,
             updated_at = datetime('now')
           WHERE id = ? AND status = 'completed'`
        )
        .run(prepOrderId);
    }
  });

  return {
    state: await getKitchenMutationState(ownerId, { isAdmin: true, includeMovements: true }),
  };
}
