import db from './db';
import { localDateYmd, type OrderDashboardCounts } from './orders';
import { addCalendarDays } from './wedding-gift-confirmation';
import {
  buildOrderListFilterSql,
  orderListQueryForDashboardCards,
  type OrderListQuery,
} from './order-list-filters';
import { nestieeShipTodayDateRange } from './nestiee-order-demand';
import {
  buildOrderDeliveryDateExpr,
  buildOrderDueDateSql,
  buildOrderIsShippedSql,
} from './order-list-shipped-sql';

export { buildOrderDueDateSql, buildOrderIsShippedSql } from './order-list-shipped-sql';

const ORDER_LIST_FROM = `FROM orders o
       LEFT JOIN LATERAL (
         SELECT CASE
           WHEN o.fields_json IS NULL OR btrim(o.fields_json) = '' THEN '{}'::jsonb
           ELSE o.fields_json::jsonb
         END AS fj
       ) AS j ON true`;

export async function countOrderListDashboard(
  userId: number,
  listQuery: OrderListQuery,
  opts?: { today?: string; withinDays?: number },
): Promise<OrderDashboardCounts> {
  const shipped = buildOrderIsShippedSql();
  const due = buildOrderDueDateSql();
  const today = opts?.today || localDateYmd();
  const within = opts?.withinDays ?? 2;
  const urgentLimit = addCalendarDays(today, within);
  // Placeholder order must match the SQL text below: the urgent-date `?` in the SELECT list
  // comes first, then `o.user_id = ?`, then any filter placeholders appended by whereExtra.
  const params: (string | number)[] = [urgentLimit, userId];
  const whereExtra = buildOrderListFilterSql(orderListQueryForDashboardCards(listQuery), params);

  const row = (await db
    .prepare(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE NOT (${shipped}))::int AS unshipped,
         COUNT(*) FILTER (WHERE NOT (${shipped}) AND ${due} <> '' AND ${due} <= ?)::int AS urgent
       ${ORDER_LIST_FROM}
       WHERE o.user_id = ?${whereExtra}`
    )
    .get(...params)) as { total: number; unshipped: number; urgent: number } | undefined;

  return {
    total: Number(row?.total) || 0,
    unshipped: Number(row?.unshipped) || 0,
    urgent: Number(row?.urgent) || 0,
  };
}

/**
 * One scan of the dashboard filter set (materialized), then page rows and both totals.
 * Dashboard cards ignore dashFocus and nestieeShipToday, matching orderListQueryForDashboardCards.
 * The urgent card uses the server's local date, matching countOrderListDashboard.
 * The urgent list filter uses listQuery.today when the client sent one.
 */
export function buildOrdersListAggregateSql(
  userId: number,
  listQuery: OrderListQuery,
  listFieldSql: string,
  page: { limit: number; offset: number },
): { sql: string; params: (string | number)[] } {
  const dashQuery = orderListQueryForDashboardCards(listQuery);
  const params: (string | number)[] = [userId];
  const dashWhere = buildOrderListFilterSql(dashQuery, params);
  const shipped = buildOrderIsShippedSql();
  const due = buildOrderDueDateSql();
  const delivery = buildOrderDeliveryDateExpr();

  const inPageParts: string[] = ['TRUE'];
  if (listQuery.nestieeShipToday) {
    const today = listQuery.today || localDateYmd();
    const range = nestieeShipTodayDateRange(today);
    inPageParts.push(`COALESCE(status, '') = 'processing'`);
    inPageParts.push(`delivery_ymd <> ''`);
    inPageParts.push(`delivery_ymd >= ? AND delivery_ymd <= ?`);
    params.push(range.dateStart, range.dateEnd);
  }
  const dash = listQuery.dashFocus || 'all';
  if (dash === 'unshipped' || dash === 'urgent') {
    inPageParts.push('NOT is_shipped');
    if (dash === 'urgent') {
      const today = listQuery.today || localDateYmd();
      inPageParts.push(`due_ymd <> '' AND due_ymd <= ?`);
      params.push(addCalendarDays(today, 2));
    }
  }

  const cardUrgentLimit = addCalendarDays(localDateYmd(), 2);
  params.push(cardUrgentLimit, page.limit, page.offset);

  const sql = `WITH base AS MATERIALIZED (
       SELECT o.id, o.user_id, o.reference_number, o.po_number, o.name, o.description, o.status,
              o.delivery_date, o.customer_email, o.phone, o.shipping_address, o.notes, o.carton_count,
              o.quotation_id, o.total_amount, o.created_at, o.updated_at,
              o.source_platform, o.attended_at, o.order_type, o.due_date,
              ${listFieldSql},
              (${shipped}) AS is_shipped,
              (${due}) AS due_ymd,
              (${delivery}) AS delivery_ymd
       ${ORDER_LIST_FROM}
       WHERE o.user_id = ?${dashWhere}
     ),
     marked AS (
       SELECT base.*, (${inPageParts.join(' AND ')}) AS in_page
       FROM base
     ),
     aggs AS (
       SELECT
         COUNT(*)::int AS dash_total,
         COUNT(*) FILTER (WHERE NOT is_shipped)::int AS dash_unshipped,
         COUNT(*) FILTER (WHERE NOT is_shipped AND due_ymd <> '' AND due_ymd <= ?)::int AS dash_urgent,
         COUNT(*) FILTER (WHERE in_page)::int AS list_total
       FROM marked
     ),
     page AS (
       SELECT * FROM marked
       WHERE in_page
       ORDER BY updated_at DESC, id DESC
       LIMIT ? OFFSET ?
     )
     SELECT page.*, aggs.dash_total, aggs.dash_unshipped, aggs.dash_urgent, aggs.list_total
     FROM aggs
     LEFT JOIN page ON true`;

  return { sql, params };
}
