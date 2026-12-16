import db from './db';
import { wooOrderAdminUrl } from './ops-updates';
import { comparableOrderNumber, storedReceiptDate } from './ship-dashboards';

/**
 * One-shot 近期更新 row for Nestiee #12455 (InvoiceFlow order 1096, vian Ching).
 *
 * The 2026-12-21 → 2026-12-18 receipt-date change was already stored before
 * /woo-ship started recording diffs, so no ops_update_events row exists.
 * This inserts that historical line. It does not update the order: dates,
 * status, and ops_target_ship_date stay as they are.
 *
 * Safe to call on every boot and every /woo-ship read. app_migrations records
 * success, and the event's (user_id, dedupe_key) uses ON CONFLICT DO NOTHING,
 * the same key a live Nestiee sync would use for a change that lands on
 * 2026-12-18. A second run inserts nothing.
 *
 * The migration key stays unset until order 1096 is that Nestiee order and its
 * stored receipt date is still 2026-12-18. A database without the order, or an
 * order whose receipt date has already moved on, is left untouched and retried
 * later. Staff 改期 rows are not written.
 */
export const WOO_SHIP_12455_BACKFILL_MIGRATION = 'woo_ship_order_12455_receipt_date_20261214_v1';

export const WOO_SHIP_12455_BACKFILL = {
  orderId: 1096,
  orderNumber: '12455',
  eventDate: '2026-12-14',
  createdAt: '2026-12-14',
  fromDate: '2026-12-21',
  toDate: '2026-12-18',
  headline: '改收貨日期：2026-12-21 → 2026-12-18',
  tag: '改收貨日期',
  source: 'woo',
  storeUrl: 'https://nestiee.com.hk',
} as const;

export const WOO_SHIP_12455_BACKFILL_INSERT_SQL = `INSERT INTO ops_update_events (
       user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key, created_at
     ) VALUES (?, ?, 'woo', '改收貨日期', ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`;

export function wooShip12455DedupeKey(orderId: number = WOO_SHIP_12455_BACKFILL.orderId): string {
  return `${orderId}:woo:改收貨日期:date:${WOO_SHIP_12455_BACKFILL.toDate}`;
}

export interface WooShip12455BackfillOrder {
  id: number;
  userId: number;
  poNumber: string | null;
  originalOrderId: string | null;
  name: string | null;
  sourcePlatform: string | null;
  dueDate: string | null;
  fields: Record<string, unknown>;
}

/** True only for Nestiee #12455 / order 1096 while its receipt date is still 2026-12-18. */
export function wooShip12455BackfillEligible(order: WooShip12455BackfillOrder | null | undefined): boolean {
  if (!order) return false;
  if (Number(order.id) !== WOO_SHIP_12455_BACKFILL.orderId) return false;
  if (String(order.sourcePlatform || '').trim() !== 'nestiee') return false;
  if (comparableOrderNumber(order.poNumber) !== WOO_SHIP_12455_BACKFILL.orderNumber) return false;
  if (!/vian/i.test(String(order.name || ''))) return false;
  if (!Number.isFinite(order.userId) || order.userId <= 0) return false;
  return storedReceiptDate(order.fields, order.dueDate) === WOO_SHIP_12455_BACKFILL.toDate;
}

interface OrderQueryRow {
  id: number | string;
  user_id: number | string;
  po_number: string | null;
  original_order_id: string | null;
  name: string | null;
  source_platform: string | null;
  due_date: string | null;
  fields_json: string | null;
}

function parseFields(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function toOrder(row: OrderQueryRow): WooShip12455BackfillOrder {
  return {
    id: Number(row.id),
    userId: Number(row.user_id),
    poNumber: row.po_number,
    originalOrderId: row.original_order_id,
    name: row.name,
    sourcePlatform: row.source_platform,
    dueDate: row.due_date,
    fields: parseFields(row.fields_json),
  };
}

const ORDER_SQL = `SELECT id, user_id, po_number, original_order_id, name, source_platform, due_date, fields_json
     FROM orders
     WHERE id = ?`;

function wooAdminUrl(order: WooShip12455BackfillOrder): string {
  const external = String(order.originalOrderId || '').trim();
  const wooId = /^\d+$/.test(external) ? external : WOO_SHIP_12455_BACKFILL.orderNumber;
  return wooOrderAdminUrl(WOO_SHIP_12455_BACKFILL.storeUrl, wooId);
}

/**
 * Insert the #12455 receipt-date line once per database.
 * Reads the order, then inserts one ops_update_events row. No order columns are written.
 */
export async function backfillWooShipOrder12455ReceiptDateOnce(): Promise<{
  inserted: number;
  applied: boolean;
}> {
  const done = await db
    .prepare(`SELECT key FROM app_migrations WHERE key = ?`)
    .get(WOO_SHIP_12455_BACKFILL_MIGRATION);
  if (done) return { inserted: 0, applied: false };

  const existing = (await db.prepare(ORDER_SQL).get(WOO_SHIP_12455_BACKFILL.orderId)) as OrderQueryRow | undefined;
  if (!wooShip12455BackfillEligible(existing ? toOrder(existing) : null)) {
    return { inserted: 0, applied: false };
  }

  let inserted = 0;
  let applied = false;
  await db.transaction(async () => {
    const current = (await db.prepare(ORDER_SQL).get(WOO_SHIP_12455_BACKFILL.orderId)) as OrderQueryRow | undefined;
    const order = current ? toOrder(current) : null;
    if (!wooShip12455BackfillEligible(order) || !order) return;
    const result = await db.prepare(WOO_SHIP_12455_BACKFILL_INSERT_SQL).run(
      order.userId,
      order.id,
      WOO_SHIP_12455_BACKFILL.orderNumber,
      String(order.name || '').trim(),
      WOO_SHIP_12455_BACKFILL.eventDate,
      WOO_SHIP_12455_BACKFILL.headline,
      wooAdminUrl(order),
      wooShip12455DedupeKey(order.id),
      WOO_SHIP_12455_BACKFILL.createdAt,
    );
    inserted += result.changes;
    await db
      .prepare(`INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING`)
      .run(WOO_SHIP_12455_BACKFILL_MIGRATION);
    applied = true;
  });
  return { inserted, applied };
}
