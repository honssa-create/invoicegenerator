import db from './db';
import type { Order } from './orders';
import { hydrateNestieeGiftBoxQtys, orderDueDate } from './orders';
import { pickThumbnailFile } from './attachment-files';
import {
  buildOrderListFilterSql,
  orderListQueryForDashboardCards,
  type OrderListQuery,
} from './order-list-filters';
import { buildOrdersListAggregateSql, countOrderListDashboard } from './order-list-dashboard';
import type { OrderDashboardCounts } from './orders';
import { getActivities, logActivity as logActivityUnified } from './activity';
import { getInvoiceWithDetails, getLinkedInvoiceSummaryForOrder } from './invoices';
import { formatCustomerPartyBlock } from './customer-party';

interface OrderRow {
  id: number;
  user_id: number;
  reference_number: string;
  po_number: string | null;
  name: string | null;
  description: string | null;
  status: string | null;
  delivery_date: string | null;
  customer_email: string | null;
  phone: string | null;
  shipping_address: string | null;
  notes: string | null;
  carton_count: string | null;
  quotation_id: number | null;
  total_amount: number | null;
  fields_json: string | null;
  created_at: string;
  updated_at: string;
  source_platform: string | null;
  attended_at: string | null;
}

export type GetOrderOpts = {
  withActivities?: boolean;
  withLinkedDocs?: boolean;
  /** When true, linked invoice uses header + items only (no customer join / invoice files). */
  linkedInvoiceSummary?: boolean;
  withFiles?: boolean;
};

/** Default hydration for order detail bootstrap, focus refetch, and PATCH responses. */
export const ORDER_DETAIL_REL_OPTS: GetOrderOpts = {
  withActivities: false,
  withLinkedDocs: true,
  linkedInvoiceSummary: true,
  withFiles: true,
};

export function parseOrderGetOpts(request: Request): GetOrderOpts {
  const params = new URL(request.url).searchParams;
  const withActivities = params.get('activities') === '1';
  return {
    ...ORDER_DETAIL_REL_OPTS,
    withActivities,
  };
}

async function hydrate(row: OrderRow, withRelations: GetOrderOpts | boolean): Promise<Order> {
  const rel: GetOrderOpts =
    typeof withRelations === 'boolean'
      ? {
          withActivities: withRelations,
          withLinkedDocs: withRelations,
          withFiles: withRelations,
        }
      : withRelations;
  let fields: Record<string, string | boolean> = {};
  try {
    fields = row.fields_json ? JSON.parse(row.fields_json) : {};
  } catch {
    fields = {};
  }
  hydrateNestieeGiftBoxQtys(fields);

  const files = rel.withFiles
    ? (await db
        .prepare('SELECT id, path, original_name FROM order_files WHERE order_id = ? ORDER BY id')
        .all(row.id) as Order['files'])
    : [];

  const activities = rel.withActivities
    ? (await getActivities('order', row.id) as Order['activities'])
    : [];

  let linkedInvoice: Order['linked_invoice'] = null;
  if (rel.withLinkedDocs) {
    if (rel.linkedInvoiceSummary) {
      linkedInvoice = await getLinkedInvoiceSummaryForOrder(row.id, row.user_id);
    } else {
      const invRow = await db
        .prepare('SELECT id, invoice_number, status FROM invoices WHERE order_id = ? ORDER BY id DESC LIMIT 1')
        .get(row.id) as { id: number; invoice_number: string; status: string } | undefined;
      if (invRow) {
        const details = await getInvoiceWithDetails(invRow.id, row.user_id);
        const billingFromInvoice = details?.billing_address?.trim() || '';
        const billingFallback = details
          ? formatCustomerPartyBlock({
              name: details.customer_name,
              companyName: details.customer_company_name,
              phone: details.customer_phone,
              email: details.email?.trim() || details.customer_email,
              address: details.customer_address,
            })
          : '';
        linkedInvoice = {
          id: invRow.id,
          invoice_number: invRow.invoice_number,
          status: invRow.status,
          total: details?.total ?? null,
          billing_address: billingFromInvoice || billingFallback || null,
        };
      }
    }
  }

  const linkedQuotation =
    rel.withLinkedDocs && row.quotation_id
      ? (await db
          .prepare('SELECT id, quote_number, status FROM quotations WHERE id = ? AND user_id = ?')
          .get(row.quotation_id, row.user_id) as Order['linked_quotation'] | undefined) || null
      : null;

  return {
    id: row.id,
    user_id: row.user_id,
    reference_number: row.reference_number,
    po_number: row.po_number || '',
    name: row.name || '',
    description: row.description || '',
    status: row.status || 'OPEN',
    // Derived from fields (due_date / client_delivery_date); legacy DB column is fallback only.
    delivery_date: orderDueDate({ fields }) || row.delivery_date || '',
    customer_email: row.customer_email || '',
    phone: row.phone || '',
    shipping_address: row.shipping_address || '',
    notes: row.notes || '',
    carton_count: row.carton_count || '',
    quotation_id: row.quotation_id || null,
    total_amount: row.total_amount != null ? Number(row.total_amount) : null,
    fields,
    files,
    activities,
    linked_invoice: linkedInvoice,
    linked_quotation: linkedQuotation,
    created_at: row.created_at,
    updated_at: row.updated_at,
    source_platform: row.source_platform || 'manual',
    attended_at: row.attended_at || null,
  };
}

export async function getOrder(
  id: number | string,
  userId: number,
  opts?: GetOrderOpts,
): Promise<Order | null> {
  const row = await db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(id, userId) as OrderRow | undefined;
  const rel: GetOrderOpts = opts ?? {
    withActivities: true,
    withLinkedDocs: true,
    withFiles: true,
  };
  return row ? await hydrate(row, rel) : null;
}

/** List orders without order_files / activities / linked docs (detail uses getOrder). */
export async function listOrders(userId: number): Promise<Order[]> {
  const rows = await db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY updated_at DESC, id DESC')
    .all(userId) as OrderRow[];
  return Promise.all(rows.map((r) => hydrate(r, false)));
}

/** Field keys needed by board/table/accounting/cashflow — not honour_lines / nestiee blobs. */
const LIST_FIELD_KEYS = [
  'client_delivery_date',
  'tracking_no',
  'payment_status_label',
  'qty_rock_sugar',
  'qty_osmanthus',
  'qty_red_date',
  'thumbnail_file_id',
  'payment_amount', 'payment1_amount', 'payment2_amount', 'payment3_amount',
  'payment_date', 'payment_bank', 'payment_method_detail', 'payment_reference',
  'payment_receipt_path', 'payment_verified',
  'payment2_date', 'payment2_bank', 'payment2_method_detail', 'payment2_reference',
  'payment2_receipt_path', 'payment2_verified',
  'payment3_date', 'payment3_bank', 'payment3_method_detail', 'payment3_reference',
  'payment3_receipt_path', 'payment3_verified',
] as const;

type ListFieldKey = (typeof LIST_FIELD_KEYS)[number];

/** Postgres jsonb → text for list keys (avoids shipping/parsing honour_lines / nestiee blobs). */
const LIST_FIELD_SQL = LIST_FIELD_KEYS.map(
  (k) => `j.fj->>'${k}' AS f_${k}`
).join(',\n       ');

interface LeanOrderRow {
  id: number;
  user_id: number;
  reference_number: string;
  po_number: string | null;
  name: string | null;
  description: string | null;
  status: string | null;
  delivery_date: string | null;
  customer_email: string | null;
  phone: string | null;
  shipping_address: string | null;
  notes: string | null;
  carton_count: string | null;
  quotation_id: number | null;
  total_amount: number | null;
  created_at: string;
  updated_at: string;
  source_platform: string | null;
  attended_at: string | null;
  order_type: string | null;
  due_date: string | null;
  f_client_delivery_date: string | null;
  f_tracking_no: string | null;
  f_payment_status_label: string | null;
  f_qty_rock_sugar: string | null;
  f_qty_osmanthus: string | null;
  f_qty_red_date: string | null;
  f_thumbnail_file_id: string | null;
  f_payment_amount: string | null;
  f_payment1_amount: string | null;
  f_payment2_amount: string | null;
  f_payment3_amount: string | null;
  f_payment_date: string | null;
  f_payment_bank: string | null;
  f_payment_method_detail: string | null;
  f_payment_reference: string | null;
  f_payment_receipt_path: string | null;
  f_payment_verified: string | null;
  f_payment2_date: string | null;
  f_payment2_bank: string | null;
  f_payment2_method_detail: string | null;
  f_payment2_reference: string | null;
  f_payment2_receipt_path: string | null;
  f_payment2_verified: string | null;
  f_payment3_date: string | null;
  f_payment3_bank: string | null;
  f_payment3_method_detail: string | null;
  f_payment3_reference: string | null;
  f_payment3_receipt_path: string | null;
  f_payment3_verified: string | null;
}

function leanRowToOrder(row: LeanOrderRow): Order {
  const fields: Record<string, string | boolean> = {};
  const set = (key: ListFieldKey | 'order_type' | 'due_date', raw: string | null) => {
    if (raw == null || raw === '') return;
    if (key.endsWith('_verified')) {
      fields[key] = raw === 'true' || raw === '1';
      return;
    }
    fields[key] = raw;
  };
  set('order_type', row.order_type);
  set('due_date', row.due_date);
  set('client_delivery_date', row.f_client_delivery_date);
  set('tracking_no', row.f_tracking_no);
  set('payment_status_label', row.f_payment_status_label);
  set('qty_rock_sugar', row.f_qty_rock_sugar);
  set('qty_osmanthus', row.f_qty_osmanthus);
  set('qty_red_date', row.f_qty_red_date);
  set('thumbnail_file_id', row.f_thumbnail_file_id);
  set('payment_amount', row.f_payment_amount);
  set('payment1_amount', row.f_payment1_amount);
  set('payment2_amount', row.f_payment2_amount);
  set('payment3_amount', row.f_payment3_amount);
  set('payment_date', row.f_payment_date);
  set('payment_bank', row.f_payment_bank);
  set('payment_method_detail', row.f_payment_method_detail);
  set('payment_reference', row.f_payment_reference);
  set('payment_receipt_path', row.f_payment_receipt_path);
  set('payment_verified', row.f_payment_verified);
  set('payment2_date', row.f_payment2_date);
  set('payment2_bank', row.f_payment2_bank);
  set('payment2_method_detail', row.f_payment2_method_detail);
  set('payment2_reference', row.f_payment2_reference);
  set('payment2_receipt_path', row.f_payment2_receipt_path);
  set('payment2_verified', row.f_payment2_verified);
  set('payment3_date', row.f_payment3_date);
  set('payment3_bank', row.f_payment3_bank);
  set('payment3_method_detail', row.f_payment3_method_detail);
  set('payment3_reference', row.f_payment3_reference);
  set('payment3_receipt_path', row.f_payment3_receipt_path);
  set('payment3_verified', row.f_payment3_verified);

  return {
    id: row.id,
    user_id: row.user_id,
    reference_number: row.reference_number,
    po_number: row.po_number || '',
    name: row.name || '',
    description: row.description || '',
    status: row.status || 'OPEN',
    delivery_date: orderDueDate({ fields }) || row.delivery_date || '',
    customer_email: row.customer_email || '',
    phone: row.phone || '',
    shipping_address: row.shipping_address || '',
    notes: row.notes || '',
    carton_count: row.carton_count || '',
    quotation_id: row.quotation_id || null,
    total_amount: row.total_amount != null ? Number(row.total_amount) : null,
    fields,
    files: [],
    activities: [],
    linked_invoice: null,
    linked_quotation: null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    source_platform: row.source_platform || 'manual',
    attended_at: row.attended_at || null,
  };
}

export type ListOrdersSummaryOpts = {
  /** YYYY-MM — only orders whose payment_date (or created_at fallback) falls in this month. */
  paymentMonth?: string;
  /** Only orders that have any primary payment field set (accounting ledger). */
  withPaymentFields?: boolean;
  /** Attach every order_files row (heavy). Prefer includeFileListMeta for list/board. */
  includeFiles?: boolean;
  /** Thumbnail + attachment count only (default for order list API). */
  includeFileListMeta?: boolean;
  /** List page filters (orders UI). */
  listQuery?: OrderListQuery;
  limit?: number;
  offset?: number;
};

export type OrderListPage = {
  orders: Order[];
  total: number;
  limit: number;
  offset: number;
  dashboard: OrderDashboardCounts;
};

const ORDER_LIST_FROM = `FROM orders o
       LEFT JOIN LATERAL (
         SELECT CASE
           WHEN o.fields_json IS NULL OR btrim(o.fields_json) = '' THEN '{}'::jsonb
           ELSE o.fields_json::jsonb
         END AS fj
       ) AS j ON true`;

/** Batch-load design-proof attachments for a lean order list (one query). */
async function attachOrderFiles(orders: Order[]): Promise<Order[]> {
  if (!orders.length) return orders;
  const ids = orders.map((o) => o.id);
  const placeholders = ids.map(() => '?').join(',');
  const rows = (await db
    .prepare(
      `SELECT id, order_id, path, original_name FROM order_files
       WHERE order_id IN (${placeholders}) ORDER BY id`
    )
    .all(...ids)) as Array<{ id: number; order_id: number; path: string; original_name: string | null }>;

  const map = new Map<number, Order['files']>();
  for (const r of rows) {
    const list = map.get(r.order_id);
    const file = { id: r.id, path: r.path, original_name: r.original_name };
    if (list) list.push(file);
    else map.set(r.order_id, [file]);
  }
  for (const o of orders) {
    o.files = map.get(o.id) || [];
  }
  return orders;
}

/** One thumbnail (if any) + total attachment count — avoids loading every proof file. */
async function attachOrderListFileMeta(orders: Order[]): Promise<Order[]> {
  if (!orders.length) return orders;
  const ids = orders.map((o) => o.id);
  const placeholders = ids.map(() => '?').join(',');

  const thumbIdSet = new Set<number>();
  for (const o of orders) {
    const raw = o.fields?.thumbnail_file_id;
    const id = typeof raw === 'string' ? parseInt(raw, 10) : typeof raw === 'number' ? raw : 0;
    if (id > 0) thumbIdSet.add(id);
  }
  const thumbIds = Array.from(thumbIdSet);
  const thumbPlaceholders = thumbIds.map(() => '?').join(',');

  type FileRow = {
    id: number;
    order_id: number;
    path: string;
    original_name: string | null;
  };

  const [countRows, thumbRows, firstRows] = await Promise.all([
    db
      .prepare(
        `SELECT order_id, COUNT(*)::int AS cnt FROM order_files
         WHERE order_id IN (${placeholders}) GROUP BY order_id`
      )
      .all(...ids) as Promise<Array<{ order_id: number; cnt: number }>>,
    thumbIds.length
      ? (db
          .prepare(
            `SELECT id, order_id, path, original_name FROM order_files
             WHERE id IN (${thumbPlaceholders})`
          )
          .all(...thumbIds) as Promise<FileRow[]>)
      : Promise.resolve([] as FileRow[]),
    db
      .prepare(
        `SELECT DISTINCT ON (order_id) id, order_id, path, original_name
         FROM order_files
         WHERE order_id IN (${placeholders})
         ORDER BY order_id, id ASC`
      )
      .all(...ids) as Promise<FileRow[]>,
  ]);

  const countByOrder = new Map(countRows.map((r) => [r.order_id, r.cnt]));
  const fileById = new Map<number, Order['files'][number]>();
  for (const r of thumbRows) {
    fileById.set(r.id, { id: r.id, path: r.path, original_name: r.original_name });
  }
  const firstByOrder = new Map<number, Order['files'][number]>();
  for (const r of firstRows) {
    firstByOrder.set(r.order_id, { id: r.id, path: r.path, original_name: r.original_name });
  }

  for (const o of orders) {
    o.attachment_count = countByOrder.get(o.id) || 0;
    const thumbRaw = o.fields?.thumbnail_file_id;
    const thumbId =
      typeof thumbRaw === 'string' ? parseInt(thumbRaw, 10) : typeof thumbRaw === 'number' ? thumbRaw : 0;
    const filesForPick: Order['files'] = [];
    const fromFirst = firstByOrder.get(o.id);
    if (fromFirst) filesForPick.push(fromFirst);
    if (thumbId > 0) {
      const explicit = fileById.get(thumbId);
      if (explicit && !filesForPick.some((f) => f.id === explicit.id)) filesForPick.push(explicit);
    }
    const thumb = pickThumbnailFile(filesForPick, o.fields);
    o.files = thumb ? [thumb] : [];
  }
  return orders;
}

/**
 * Lean list for table/board/accounting/cashflow: core columns + list field keys via jsonb,
 * without parsing full fields_json blobs in Node.
 */
export async function listOrdersPage(
  userId: number,
  opts: ListOrdersSummaryOpts = {},
): Promise<OrderListPage> {
  const limit = Math.min(5000, Math.max(1, opts.limit ?? 200));
  const offset = Math.max(0, opts.offset ?? 0);
  // Payment ledger filters are a different WHERE than the dashboard cards.
  // The orders UI path (no payment month / payment-field filter) is one scan.
  if (!opts.paymentMonth && !opts.withPaymentFields) {
    return listOrdersPageAggregate(userId, opts, limit, offset);
  }
  return listOrdersPageSeparate(userId, opts, limit, offset);
}

async function listOrdersPageAggregate(
  userId: number,
  opts: ListOrdersSummaryOpts,
  limit: number,
  offset: number,
): Promise<OrderListPage> {
  const { sql, params } = buildOrdersListAggregateSql(
    userId,
    opts.listQuery ?? {},
    LIST_FIELD_SQL,
    { limit, offset },
  );
  const rows = (await db.prepare(sql).all(...params)) as Array<
    LeanOrderRow & {
      id: number | null;
      dash_total: number | null;
      dash_unshipped: number | null;
      dash_urgent: number | null;
      list_total: number | null;
    }
  >;
  const first = rows[0];
  const dashboard: OrderDashboardCounts = {
    total: Number(first?.dash_total) || 0,
    unshipped: Number(first?.dash_unshipped) || 0,
    urgent: Number(first?.dash_urgent) || 0,
  };
  const total = Number(first?.list_total) || 0;
  let orders = rows.filter((row) => row.id != null).map(leanRowToOrder);
  if (opts.includeFiles) orders = await attachOrderFiles(orders);
  else if (opts.includeFileListMeta !== false) orders = await attachOrderListFileMeta(orders);
  return { orders, total, limit, offset, dashboard };
}

async function listOrdersPageSeparate(
  userId: number,
  opts: ListOrdersSummaryOpts,
  limit: number,
  offset: number,
): Promise<OrderListPage> {
  const { whereExtra, params } = buildListWhere(userId, opts);
  const listQuery = opts.listQuery ?? {};

  const countParams: (string | number)[] = [userId];
  const countWhere = buildOrderListFilterSql(listQuery, countParams);

  const [dashboard, totalRow, rows] = await Promise.all([
    countOrderListDashboard(userId, orderListQueryForDashboardCards(listQuery)),
    db
      .prepare(
        `SELECT COUNT(*)::int AS total
         ${ORDER_LIST_FROM}
         WHERE o.user_id = ?${countWhere}`
      )
      .get(...countParams) as Promise<{ total: number } | undefined>,
    (async () => {
      const listParams = [...params, limit, offset];
      return (await db
    .prepare(
      `SELECT o.id, o.user_id, o.reference_number, o.po_number, o.name, o.description, o.status,
              o.delivery_date, o.customer_email, o.phone, o.shipping_address, o.notes, o.carton_count,
              o.quotation_id, o.total_amount, o.created_at, o.updated_at,
              o.source_platform, o.attended_at, o.order_type, o.due_date,
              ${LIST_FIELD_SQL}
       ${ORDER_LIST_FROM}
       WHERE o.user_id = ?${whereExtra}
       ORDER BY o.updated_at DESC, o.id DESC
       LIMIT ? OFFSET ?`
      )
        .all(...listParams)) as LeanOrderRow[];
    })(),
  ]);

  const total = Number(totalRow?.total) || 0;

  let orders = rows.map(leanRowToOrder);
  if (opts.includeFiles) orders = await attachOrderFiles(orders);
  else if (opts.includeFileListMeta !== false) orders = await attachOrderListFileMeta(orders);

  return { orders, total, limit, offset, dashboard };
}

function buildListWhere(
  userId: number,
  opts: ListOrdersSummaryOpts,
): { whereExtra: string; params: (string | number)[] } {
  const params: (string | number)[] = [userId];
  let whereExtra = '';

  if (opts.paymentMonth && /^\d{4}-\d{2}$/.test(opts.paymentMonth)) {
    whereExtra += ` AND (
      (NULLIF(j.fj->>'payment_date', '') IS NOT NULL AND (j.fj->>'payment_date') LIKE ?)
      OR (
        (j.fj->>'payment_date' IS NULL OR j.fj->>'payment_date' = '')
        AND o.created_at LIKE ?
      )
    )`;
    params.push(`${opts.paymentMonth}%`, `${opts.paymentMonth}%`);
  }

  if (opts.withPaymentFields) {
    whereExtra += ` AND (
      NULLIF(j.fj->>'payment_amount', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment_date', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment_bank', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment_method_detail', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment_reference', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment_receipt_path', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment2_amount', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment2_date', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment2_bank', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment2_reference', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment2_receipt_path', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment3_amount', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment3_date', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment3_bank', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment3_reference', '') IS NOT NULL
      OR NULLIF(j.fj->>'payment3_receipt_path', '') IS NOT NULL
    )`;
  }

  if (opts.listQuery) {
    whereExtra += buildOrderListFilterSql(opts.listQuery, params);
  }

  return { whereExtra, params };
}

export async function listOrdersSummary(
  userId: number,
  opts: ListOrdersSummaryOpts = {}
): Promise<Order[]> {
  if (opts.limit != null || opts.offset != null || opts.listQuery) {
    const page = await listOrdersPage(userId, opts);
    return page.orders;
  }
  const { whereExtra, params } = buildListWhere(userId, opts);

  const rows = (await db
    .prepare(
      `SELECT o.id, o.user_id, o.reference_number, o.po_number, o.name, o.description, o.status,
              o.delivery_date, o.customer_email, o.phone, o.shipping_address, o.notes, o.carton_count,
              o.quotation_id, o.total_amount, o.created_at, o.updated_at,
              o.source_platform, o.attended_at, o.order_type, o.due_date,
              ${LIST_FIELD_SQL}
       ${ORDER_LIST_FROM}
       WHERE o.user_id = ?${whereExtra}
       ORDER BY o.updated_at DESC, o.id DESC`
    )
    .all(...params)) as LeanOrderRow[];

  const orders = rows.map(leanRowToOrder);
  if (opts.includeFiles) return attachOrderFiles(orders);
  if (opts.includeFileListMeta !== false) return attachOrderListFileMeta(orders);
  return orders;
}

/** Dropdown options for linking orders to invoices (id + labels only). */
export async function listOrderOptions(
  userId: number
): Promise<{ id: number; reference_number: string; po_number: string; name: string }[]> {
  return (await db
    .prepare(
      `SELECT id, reference_number, COALESCE(po_number, '') AS po_number, COALESCE(name, '') AS name
       FROM orders WHERE user_id = ? ORDER BY updated_at DESC, id DESC`
    )
    .all(userId)) as { id: number; reference_number: string; po_number: string; name: string }[];
}

export async function logActivity(
  orderId: number | string,
  userId: number,
  kind: 'comment' | 'activity',
  author: string,
  body: string
) {
  await logActivityUnified('order', orderId, userId, kind, author, body);
}
