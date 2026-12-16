import db from './db';
import { clickUpTaskUrl, hkClock, wooOrderAdminUrl } from './ops-updates';
import { backfillWooShipOrder12455ReceiptDateOnce } from './woo-ship-12455-backfill';
import {
  buildWeddingShipBoard,
  buildWooShipChangeDrafts,
  buildWooShipDays,
  isWooSourcePlatform,
  storedReceiptDate,
  type ShipChange,
  type WeddingOrderSide,
  type WeddingShipDay,
  type WeddingShipRow,
  type WooShipDay,
  type WooShipOrderInput,
  type WooShipRow,
} from './ship-dashboards';
import { getWooStoreConfigs } from './woocommerce';

interface OrderRow {
  id: number;
  source_platform: string;
  original_order_id: string | null;
  po_number: string | null;
  name: string | null;
  status: string | null;
  phone: string | null;
  shipping_address: string | null;
  due_date: string | null;
  fields_json: string | null;
  order_type: string | null;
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

function orderNumberOf(row: OrderRow): string {
  return String(row.po_number || '').trim() || String(row.original_order_id || '').trim() || String(row.id);
}

function phoneOf(row: OrderRow, fields: Record<string, unknown>): string {
  const column = String(row.phone || '').trim();
  if (column) return column;
  return String(fields.contact_method || '').trim();
}

export interface WooShipDashboard {
  today: string;
  days: WooShipDay[];
  undated: WooShipRow[];
  changes: ShipChange[];
  orderCount: number;
}

export interface WeddingShipDashboard {
  today: string;
  days: WeddingShipDay[];
  undated: WeddingShipRow[];
  orderCount: number;
  mismatchCount: number;
}

export async function recordWooShipChanges(
  userId: number,
  input: {
    orderId: number;
    orderNumber: string;
    customerName: string;
    sourceUrl?: string;
    previousAddress?: string | null;
    nextAddress?: string | null;
    previousReceiptDate?: string | null;
    nextReceiptDate?: string | null;
  },
): Promise<void> {
  const drafts = buildWooShipChangeDrafts(input);
  if (!drafts.length || !input.orderId) return;
  try {
    const eventDate = hkClock().ymd;
    const insert = db.prepare(
      `INSERT INTO ops_update_events (
         user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key
       ) VALUES (?, ?, 'woo', ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
    );
    for (const draft of drafts) {
      await insert.run(
        userId,
        input.orderId,
        draft.tag,
        input.orderNumber,
        input.customerName,
        eventDate,
        draft.headline,
        input.sourceUrl || '',
        `${input.orderId}:woo:${draft.tag}:${draft.signature}`,
      );
    }
  } catch (err) {
    console.error('[woo-ship] change log failed', err);
  }
}

export async function loadWooShipDashboard(userId: number): Promise<WooShipDashboard> {
  // Same one-shot as boot. A skipped schema boot still records #12455 on the next read.
  await backfillWooShipOrder12455ReceiptDateOnce();
  const today = hkClock().ymd;
  const [stores, orderRows, eventRows, rescheduleRows] = await Promise.all([
    getWooStoreConfigs(userId),
    db
      .prepare(
        `SELECT id, source_platform, original_order_id, po_number, name, status, phone,
                shipping_address, due_date, fields_json, order_type
         FROM orders
         WHERE user_id = ?
           AND source_platform = 'nestiee'
           AND LOWER(COALESCE(status, '')) = 'processing'`,
      )
      .all(userId) as Promise<OrderRow[]>,
    db
      .prepare(
        `SELECT id, order_id, tag, order_number, customer_name, event_date, headline
         FROM ops_update_events
         WHERE user_id = ? AND source = 'woo'
           AND tag IN ('改地址', '地址更新', '改收貨日期')
         ORDER BY event_date DESC, id DESC
         LIMIT 300`,
      )
      .all(userId) as Promise<
      {
        id: number;
        order_id: number | null;
        tag: string;
        order_number: string | null;
        customer_name: string | null;
        event_date: string | null;
        headline: string;
      }[]
    >,
    db
      .prepare(
        `SELECT l.id, l.order_id, l.order_number, l.from_date, l.to_date, l.created_at, o.name AS customer_name
         FROM ops_reschedule_log l
         LEFT JOIN orders o ON o.id = l.order_id AND o.user_id = l.user_id
         WHERE l.user_id = ?
         ORDER BY l.id DESC
         LIMIT 200`,
      )
      .all(userId) as Promise<
      {
        id: number;
        order_id: number | null;
        order_number: string | null;
        from_date: string | null;
        to_date: string | null;
        created_at: string | null;
        customer_name: string | null;
      }[]
    >,
  ]);

  const storeUrl = stores.find((store) => store.platform === 'nestiee')?.storeUrl || 'https://nestiee.com.hk';
  const inputs: WooShipOrderInput[] = orderRows.map((row) => {
    const fields = parseFields(row.fields_json);
    return {
      id: row.id,
      orderNumber: orderNumberOf(row),
      name: String(row.name || ''),
      status: String(row.status || ''),
      wooStatus: String(fields.woo_status || ''),
      receiptDate: storedReceiptDate(fields, row.due_date),
      address: String(row.shipping_address || ''),
      sourceUrl: wooOrderAdminUrl(storeUrl, String(row.original_order_id || '')),
    };
  });
  const board = buildWooShipDays(inputs);

  const changes: ShipChange[] = [];
  for (const row of eventRows) {
    const tag = String(row.tag || '');
    changes.push({
      id: `woo-${row.id}`,
      eventDate: String(row.event_date || '').slice(0, 10),
      kind: tag === '改收貨日期' ? 'delivery_date' : 'address',
      tag,
      orderNumber: String(row.order_number || ''),
      customerName: String(row.customer_name || ''),
      headline: row.headline,
      orderId: row.order_id,
      localUrl: row.order_id ? `/orders/${row.order_id}` : '',
    });
  }
  for (const row of rescheduleRows) {
    const fromDate = String(row.from_date || '').trim();
    const toDate = String(row.to_date || '').trim();
    changes.push({
      id: `reschedule-${row.id}`,
      eventDate: String(row.created_at || '').slice(0, 10),
      kind: 'ship_date',
      tag: '改期',
      orderNumber: String(row.order_number || ''),
      customerName: String(row.customer_name || ''),
      headline: `改期 ${fromDate || '—'} → ${toDate || '—'}`,
      orderId: row.order_id,
      localUrl: row.order_id ? `/orders/${row.order_id}` : '',
    });
  }

  return {
    today,
    days: board.days,
    undated: board.undated,
    changes,
    orderCount: board.days.reduce((sum, day) => sum + day.rows.length, 0) + board.undated.length,
  };
}

export async function loadWeddingShipDashboard(userId: number): Promise<WeddingShipDashboard> {
  const today = hkClock().ymd;
  const clickupRows = (await db
    .prepare(
      `SELECT id, source_platform, original_order_id, po_number, name, status, phone,
              shipping_address, due_date, fields_json, order_type
       FROM orders
       WHERE user_id = ?
         AND source_platform = 'clickup'
         AND COALESCE(order_type, '') = '燕窩回禮燉製'
         AND COALESCE(status, '') NOT IN ('已交給司機/寄出', '司機送到', '已跟客人問好, 訂單完成')`,
    )
    .all(userId)) as OrderRow[];

  const numbers = Array.from(
    new Set(clickupRows.map((row) => String(row.po_number || '').trim()).filter(Boolean)),
  );
  let wooRows: OrderRow[] = [];
  if (numbers.length) {
    const marks = numbers.map(() => '?').join(', ');
    wooRows = (await db
      .prepare(
        `SELECT id, source_platform, original_order_id, po_number, name, status, phone,
                shipping_address, due_date, fields_json, order_type
         FROM orders
         WHERE user_id = ?
           AND source_platform IN ('nestiee', 'honour', 'honour_en', 'cupmoka')
           AND po_number IN (${marks})`,
      )
      .all(userId, ...numbers)) as OrderRow[];
  }

  const stores = await getWooStoreConfigs(userId);
  const storeUrl = stores.find((store) => store.platform === 'nestiee')?.storeUrl || 'https://nestiee.com.hk';

  const toSide = (row: OrderRow, sourceUrl: string): WeddingOrderSide => {
    const fields = parseFields(row.fields_json);
    return {
      orderId: row.id,
      // Match on the customer-facing order number only. A ClickUp task id is not a Woo order number.
      orderNumber: String(row.po_number || '').trim(),
      name: String(row.name || ''),
      status: String(row.status || ''),
      receiptDate: storedReceiptDate(fields, row.due_date),
      address: String(row.shipping_address || ''),
      phone: phoneOf(row, fields),
      orderType: String(row.order_type || fields.order_type || ''),
      sourceUrl,
    };
  };

  const clickup = clickupRows.map((row) => toSide(row, clickUpTaskUrl(String(row.original_order_id || ''))));
  const woo = wooRows
    .filter((row) => isWooSourcePlatform(row.source_platform))
    .map((row) => toSide(row, wooOrderAdminUrl(storeUrl, String(row.original_order_id || ''))));
  const board = buildWeddingShipBoard(clickup, woo);
  const orderCount = board.days.reduce((sum, day) => sum + day.rows.length, 0) + board.undated.length;
  return {
    today,
    days: board.days,
    undated: board.undated,
    orderCount,
    mismatchCount: board.mismatchCount,
  };
}
