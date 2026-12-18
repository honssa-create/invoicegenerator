/**
 * Ship dashboards for Nestiee Woo processing orders and ClickUp wedding orders.
 *
 * 寄出日期 on the Woo dashboard is display-only. Tuesday–Friday 收貨日期 ship one
 * calendar day earlier. Saturday, Sunday, and Monday 收貨日期 ship on the Friday
 * immediately before that Hong Kong calendar day. The list groups by that ship date,
 * so those three receipt days share one Friday group.
 * That display rule is independent of OPS_TARGET_SHIP_OFFSET_DAYS (今日送貨 / 明日送貨
 * on /ops-updates use the delivery date itself). Wedding 回禮出貨 groups by 收貨日期
 * and does not use this offset.
 *
 * Wedding 資料不符 compares dates already stored on the order. It does not call
 * clickUpMsToDateYmd and does not convert time zones. A ClickUp unix-ms field that
 * was saved as the UTC date (for example 17/12/2026 04:00 HKT stored as 2026-12-16)
 * will disagree with a WooCommerce calendar date of 2026-12-17 and show up here.
 */

import { isNestieeWeddingWooStatus } from './nestiee-woo-status';
import {
  isOrderShipped,
  isWeddingGiftOrderType,
  WEDDING_GIFT_ORDER_TYPE,
} from './orders';
import { formatCalendarDayLabel, formatMonthDay, normalizeIsoDate, resolveTargetShipDate } from './ops-updates';
import { addCalendarDays } from './wedding-gift-confirmation';

/**
 * Days subtracted from a Tuesday–Friday receipt date for the Woo dashboard 寄出日期
 * column only. Saturday, Sunday, and Monday use the previous Friday instead.
 */
export const WOO_SHIP_OFFSET_DAYS = 1;

/** JS weekday: 0 Sunday, 1 Monday, 6 Saturday. Those receipts ship on Friday. */
const WOO_FRIDAY_SHIP_WEEKDAYS = new Set([0, 1, 6]);

/** One Hong Kong weekday character. Index matches Date.getUTCDay(). */
const WOO_SHIP_WEEKDAY = ['日', '一', '二', '三', '四', '五', '六'] as const;

/** Nestiee status Vanessa calls 處理中. */
export const WOO_PROCESSING_STATUS = 'processing';

/**
 * WooCommerce admin badge for Processing (`.order-status.status-processing`).
 * Background `#c6e1c6`, text `#5b841b`. The orders list uses a different amber
 * for the same stored status; this pair is only the /woo-ship badge.
 */
export const WOO_PROCESSING_BADGE_STYLE = {
  backgroundColor: '#c6e1c6',
  color: '#5b841b',
} as const;

/** Inclusive Hong Kong days shown before the "show earlier" control. Today counts as day 1. */
export const WOO_CHANGE_PREVIEW_DAYS = 3;

export const WOO_SHIP_PAGE_PATH = '/woo-ship';
export const WEDDING_SHIP_PAGE_PATH = '/wedding-ship';

const WOO_SOURCE_PLATFORMS = new Set(['nestiee', 'honour', 'honour_en', 'cupmoka']);

export function isWooSourcePlatform(platform: string | null | undefined): boolean {
  return WOO_SOURCE_PLATFORMS.has(String(platform || '').trim());
}

export function isWooProcessingStatus(status: string | null | undefined): boolean {
  return String(status || '').trim().toLowerCase() === WOO_PROCESSING_STATUS;
}

/** Receipt / 收貨日期 already stored on the order. No timezone conversion. */
export function storedReceiptDate(
  fields: Record<string, unknown> | null | undefined,
  dueColumn?: string | null,
): string {
  return resolveTargetShipDate(fields, dueColumn, 0).deliveryDate;
}

/** Weekday of a YYYY-MM-DD calendar day. The stored date is already the Hong Kong day. */
function calendarWeekday(isoDate: string): number {
  const [year, month, day] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

/**
 * Woo dashboard 寄出日期 from the stored 收貨日期. Blank when the receipt date is blank.
 * Saturday, Sunday, and Monday → the Friday immediately before.
 * Any other weekday → that receipt date minus one calendar day.
 */
export function wooShipDateFromReceipt(receiptDate: string | null | undefined): string {
  const day = normalizeIsoDate(receiptDate);
  if (!day) return '';
  const weekday = calendarWeekday(day);
  if (WOO_FRIDAY_SHIP_WEEKDAYS.has(weekday)) {
    const daysBackToFriday = (weekday - 5 + 7) % 7;
    return addCalendarDays(day, -daysBackToFriday);
  }
  return addCalendarDays(day, -WOO_SHIP_OFFSET_DAYS);
}

/**
 * `/woo-ship` display: `12月18日 (五)`.
 * Space, then half-width parentheses, then one weekday character.
 * The YYYY-MM-DD is already the Hong Kong calendar day.
 */
export function formatWooShipMonthDay(isoDate: string | null | undefined): string {
  const day = normalizeIsoDate(isoDate);
  if (!day) return '';
  const weekday = WOO_SHIP_WEEKDAY[calendarWeekday(day)] || '';
  const label = formatMonthDay(day);
  return weekday ? `${label} (${weekday})` : label;
}

/** Group heading on `/woo-ship`: `12月18日 (五)（3單）`. */
export function formatWooShipDayHeading(iso: string, count: number): string {
  return `${formatWooShipMonthDay(iso)}（${count}單）`;
}

/** Replace YYYY-MM-DD dates in text shown on `/woo-ship`. Stored headlines stay unchanged. */
export function formatWooShipShownText(text: string): string {
  return String(text || '').replace(/\d{4}-\d{2}-\d{2}/g, (iso) => formatWooShipMonthDay(iso) || iso);
}

export function comparableOrderNumber(value: string | null | undefined): string {
  return String(value || '')
    .replace(/^#/, '')
    .trim()
    .toLowerCase();
}

export function comparableAddress(value: string | null | undefined): string {
  return String(value || '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

export function comparablePhone(value: string | null | undefined): string {
  return String(value || '').replace(/\D/g, '');
}

function clipText(value: string, max = 80): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  if (!text) return '空白';
  if (text.length <= max) return text;
  return `${text.slice(0, max)}…`;
}

export interface WooShipOrderInput {
  id: number;
  orderNumber: string;
  name: string;
  status: string;
  /** Raw WooCommerce status slug when the hub has stored `fields.woo_status`. */
  wooStatus?: string;
  receiptDate: string;
  address: string;
  sourceUrl?: string;
}

export interface WooShipRow {
  orderId: number;
  orderNumber: string;
  name: string;
  status: string;
  statusLabel: '處理中';
  shipDate: string;
  receiptDate: string;
  address: string;
  localUrl: string;
  sourceUrl: string;
}

export interface WooShipDay {
  date: string;
  heading: string;
  rows: WooShipRow[];
}

function compareOrderNumbers(a: string, b: string): number {
  return a.localeCompare(b, 'en', { numeric: true });
}

function toWooRow(order: WooShipOrderInput): WooShipRow {
  const receiptDate = normalizeIsoDate(order.receiptDate);
  return {
    orderId: order.id,
    orderNumber: String(order.orderNumber || '').replace(/^#/, '').trim() || String(order.id),
    name: String(order.name || '').trim() || '—',
    status: WOO_PROCESSING_STATUS,
    statusLabel: '處理中',
    shipDate: wooShipDateFromReceipt(receiptDate),
    receiptDate,
    address: String(order.address || '').trim(),
    localUrl: `/orders/${order.id}`,
    sourceUrl: String(order.sourceUrl || ''),
  };
}

function isUndatedWeddingWooOrder(order: WooShipOrderInput): boolean {
  return isNestieeWeddingWooStatus(order.wooStatus) || isNestieeWeddingWooStatus(order.status);
}

/**
 * Processing Nestiee orders only, grouped by 寄出日期, earliest day first.
 * Saturday, Sunday, and Monday receipts share the Friday ship group.
 * Orders with no receipt date stay in `undated` and are not given a ship date.
 * Undated 燕窩回禮 / wedding Woo statuses are left out of this page. A dated row with
 * the same Woo status stays in its ship-day group.
 */
export function buildWooShipDays(orders: WooShipOrderInput[]): { days: WooShipDay[]; undated: WooShipRow[] } {
  const dated = new Map<string, WooShipRow[]>();
  const undated: WooShipRow[] = [];
  for (const order of orders) {
    if (!isWooProcessingStatus(order.status)) continue;
    const row = toWooRow(order);
    if (!row.shipDate) {
      if (isUndatedWeddingWooOrder(order)) continue;
      undated.push(row);
      continue;
    }
    const list = dated.get(row.shipDate) || [];
    list.push(row);
    dated.set(row.shipDate, list);
  }
  const days = Array.from(dated.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, rows]) => ({
      date,
      heading: formatWooShipDayHeading(date, rows.length),
      rows: rows.sort((a, b) => compareOrderNumbers(a.orderNumber, b.orderNumber)),
    }));
  undated.sort((a, b) => compareOrderNumbers(a.orderNumber, b.orderNumber));
  return { days, undated };
}

/** Which calendar date the /woo-ship list filter uses. Default is 寄出日期. */
export type WooShipDateField = 'ship' | 'receipt';

export interface WooShipDateFilter {
  field: WooShipDateField;
  from: string;
  to: string;
}

/** A filter is active when either end is a real YYYY-MM-DD. Blank means the full list. */
export function wooShipDateFilterActive(filter: WooShipDateFilter | null | undefined): boolean {
  return Boolean(normalizeIsoDate(filter?.from) || normalizeIsoDate(filter?.to));
}

/**
 * Inclusive Hong Kong calendar-day range. Ship and receipt values are already
 * YYYY-MM-DD calendar days (寄出日期 is display-only: Friday before a Sat/Sun/Mon
 * receipt, otherwise the receipt day minus one).
 * A single day is `from === to`, or one end left blank. Undated rows have no
 * day, so an active filter hides them. Stored dates are not changed.
 */
export function filterWooShipBoard(
  days: WooShipDay[],
  undated: WooShipRow[],
  filter: WooShipDateFilter | null | undefined,
): { days: WooShipDay[]; undated: WooShipRow[] } {
  if (!wooShipDateFilterActive(filter)) return { days, undated };
  const from = normalizeIsoDate(filter?.from) || normalizeIsoDate(filter?.to);
  const to = normalizeIsoDate(filter?.to) || from;
  const start = from <= to ? from : to;
  const end = from <= to ? to : from;
  const field = filter?.field === 'receipt' ? 'receiptDate' : 'shipDate';
  const nextDays = days
    .map((day) => ({
      ...day,
      rows: day.rows.filter((row) => {
        const value = normalizeIsoDate(row[field]);
        return Boolean(value) && value >= start && value <= end;
      }),
    }))
    .filter((day) => day.rows.length > 0)
    .map((day) => ({
      ...day,
      heading: formatWooShipDayHeading(day.date, day.rows.length),
    }));
  return { days: nextDays, undated: [] };
}

export type WooChangeKind = 'address' | 'delivery_date' | 'ship_date';

export interface ShipChange {
  id: string;
  eventDate: string;
  kind: WooChangeKind;
  tag: string;
  orderNumber: string;
  customerName: string;
  headline: string;
  orderId: number | null;
  localUrl: string;
}

export interface WooChangeDraft {
  tag: '改地址' | '地址更新' | '改收貨日期';
  headline: string;
  signature: string;
}

/** Diff a Nestiee order update. Repeat syncs of the same resulting value share a signature. */
export function buildWooShipChangeDrafts(input: {
  previousAddress?: string | null;
  nextAddress?: string | null;
  previousReceiptDate?: string | null;
  nextReceiptDate?: string | null;
}): WooChangeDraft[] {
  const drafts: WooChangeDraft[] = [];
  const beforeAddress = comparableAddress(input.previousAddress);
  const afterAddress = comparableAddress(input.nextAddress);
  if (beforeAddress !== afterAddress) {
    const shownBefore = clipText(String(input.previousAddress || ''));
    const shownAfter = clipText(String(input.nextAddress || ''));
    const firstFill = !beforeAddress && Boolean(afterAddress);
    drafts.push({
      tag: firstFill ? '地址更新' : '改地址',
      headline: firstFill ? `地址更新：${shownAfter}` : `改地址：${shownBefore} → ${shownAfter}`,
      signature: `addr:${afterAddress}`,
    });
  }
  const beforeDate = normalizeIsoDate(input.previousReceiptDate);
  const afterDate = normalizeIsoDate(input.nextReceiptDate);
  if (beforeDate !== afterDate && (beforeDate || afterDate)) {
    drafts.push({
      tag: '改收貨日期',
      headline: `改收貨日期：${beforeDate || '空白'} → ${afterDate || '空白'}`,
      signature: `date:${afterDate}`,
    });
  }
  return drafts;
}

export function wooChangePreviewStart(today: string, previewDays = WOO_CHANGE_PREVIEW_DAYS): string {
  const end = normalizeIsoDate(today);
  if (!end) return '';
  const days = Math.max(1, previewDays);
  return addCalendarDays(end, -(days - 1));
}

function changeSort(a: ShipChange, b: ShipChange): number {
  if (a.eventDate !== b.eventDate) return a.eventDate < b.eventDate ? 1 : -1;
  return a.id < b.id ? 1 : -1;
}

/**
 * Last `previewDays` calendar days, including today. Older changes stay out of the
 * collapsed preview. A missing date is treated as older so it is not shown as recent.
 * A future event date stays with the preview so it is not hidden behind "earlier".
 */
export function partitionWooChanges(
  changes: ShipChange[],
  today: string,
  previewDays = WOO_CHANGE_PREVIEW_DAYS,
): { recent: ShipChange[]; older: ShipChange[] } {
  const start = wooChangePreviewStart(today, previewDays);
  const recent: ShipChange[] = [];
  const older: ShipChange[] = [];
  for (const change of changes) {
    const day = normalizeIsoDate(change.eventDate);
    if (!start || !day || day < start) older.push(change);
    else recent.push(change);
  }
  recent.sort(changeSort);
  older.sort(changeSort);
  return { recent, older };
}

/**
 * Collapsed view shows no change rows. Expanding shows the last 3 days.
 * `showOlder` is the extra control for changes before that window.
 */
export function visibleWooChanges(
  changes: ShipChange[],
  today: string,
  view: { expanded: boolean; showOlder: boolean },
  previewDays = WOO_CHANGE_PREVIEW_DAYS,
): { recent: ShipChange[]; older: ShipChange[]; visible: ShipChange[] } {
  const parts = partitionWooChanges(changes, today, previewDays);
  if (!view.expanded) return { ...parts, visible: [] };
  return {
    ...parts,
    visible: view.showOlder ? [...parts.recent, ...parts.older] : parts.recent,
  };
}

/** Latest recorded 改收貨日期 for one order, shown on its 待寄出 row. */
export interface WooRowDateChange {
  changeId: string;
  eventDate: string;
  fromDate: string;
  toDate: string;
}

const RECEIPT_DATE_HEADLINE = /^改收貨日期：\s*(.*?)\s*→\s*(.*?)\s*$/;

function shownReceiptDate(value: string): string {
  const text = value.trim();
  return !text || text === '空白' ? '' : text;
}

/**
 * Newest 改收貨日期 per order.
 * Only source='woo' receipt-date rows count (kind `delivery_date`, tag `改收貨日期`).
 * Staff 改期 rows (kind `ship_date`, from ops_reschedule_log) and address rows are ignored.
 * Matched by order id. A row with no order id falls back to the order number.
 * The 3-day 近期更新 window does not apply: an older recorded change still marks the row.
 */
export function latestReceiptDateChangesByOrder(changes: ShipChange[]): {
  byOrderId: Map<number, WooRowDateChange>;
  byOrderNumber: Map<string, WooRowDateChange>;
} {
  const byOrderId = new Map<number, WooRowDateChange>();
  const byOrderNumber = new Map<string, WooRowDateChange>();
  const sorted = changes
    .filter((change) => change.kind === 'delivery_date' && change.tag === '改收貨日期')
    .sort(changeSort);
  for (const change of sorted) {
    const match = RECEIPT_DATE_HEADLINE.exec(change.headline || '');
    if (!match) continue;
    const mark: WooRowDateChange = {
      changeId: change.id,
      eventDate: change.eventDate,
      fromDate: shownReceiptDate(match[1]),
      toDate: shownReceiptDate(match[2]),
    };
    if (change.orderId != null) {
      if (!byOrderId.has(change.orderId)) byOrderId.set(change.orderId, mark);
      continue;
    }
    const key = comparableOrderNumber(change.orderNumber);
    if (key && !byOrderNumber.has(key)) byOrderNumber.set(key, mark);
  }
  return { byOrderId, byOrderNumber };
}

export function receiptDateChangeForRow(
  row: Pick<WooShipRow, 'orderId' | 'orderNumber'>,
  index: ReturnType<typeof latestReceiptDateChangesByOrder>,
): WooRowDateChange | null {
  return (
    index.byOrderId.get(row.orderId) ||
    index.byOrderNumber.get(comparableOrderNumber(row.orderNumber)) ||
    null
  );
}

export interface WeddingOrderSide {
  orderId: number;
  orderNumber: string;
  name: string;
  status: string;
  receiptDate: string;
  address: string;
  phone: string;
  orderType?: string;
  sourceUrl?: string;
}

export interface WeddingMismatch {
  code: 'missing_order_number' | 'missing_woo' | 'ambiguous_woo' | 'receipt_date' | 'address' | 'phone' | 'woo_shipped';
  reason: string;
}

export interface WeddingShipRow {
  orderId: number;
  orderNumber: string;
  name: string;
  status: string;
  receiptDate: string;
  address: string;
  phone: string;
  localUrl: string;
  sourceUrl: string;
  wooOrderId: number | null;
  wooOrderNumber: string;
  wooStatus: string;
  consistent: boolean;
  mismatches: WeddingMismatch[];
}

export interface WeddingShipDay {
  date: string;
  heading: string;
  rows: WeddingShipRow[];
}

export function weddingOrderNeedsShip(order: { status?: string | null; orderType?: string | null }): boolean {
  const orderType = String(order.orderType || WEDDING_GIFT_ORDER_TYPE);
  if (!isWeddingGiftOrderType(orderType)) return false;
  return !isOrderShipped({ status: String(order.status || ''), fields: { order_type: orderType } });
}

function wooStatusLooksShipped(status: string): boolean {
  const value = status.trim().toLowerCase();
  return value === 'shipped' || value === 'completed' || value === 'delivered';
}

/**
 * Compare one ClickUp wedding order with WooCommerce rows that share its order number.
 * Dates are the stored YYYY-MM-DD strings. Equal strings match even when a ClickUp
 * timestamp would have been the next Hong Kong calendar day.
 */
export function compareWeddingWithWoo(clickup: WeddingOrderSide, wooMatches: WeddingOrderSide[]): WeddingMismatch[] {
  const orderNumber = comparableOrderNumber(clickup.orderNumber);
  if (!orderNumber) {
    return [{ code: 'missing_order_number', reason: 'ClickUp 沒有 Order #，無法對照 WooCommerce' }];
  }
  if (wooMatches.length === 0) {
    return [{ code: 'missing_woo', reason: `WooCommerce 沒有單號 #${orderNumber}` }];
  }
  if (wooMatches.length > 1) {
    return [
      {
        code: 'ambiguous_woo',
        reason: `WooCommerce 有 ${wooMatches.length} 張相同單號 #${orderNumber}，未能確定對哪一張`,
      },
    ];
  }
  const woo = wooMatches[0];
  const reasons: WeddingMismatch[] = [];
  const clickupDate = normalizeIsoDate(clickup.receiptDate);
  const wooDate = normalizeIsoDate(woo.receiptDate);
  if (clickupDate !== wooDate) {
    reasons.push({
      code: 'receipt_date',
      reason: `收貨日期不符：ClickUp ${clickupDate || '空白'}，WooCommerce ${wooDate || '空白'}`,
    });
  }
  const clickupAddress = comparableAddress(clickup.address);
  const wooAddress = comparableAddress(woo.address);
  if (clickupAddress !== wooAddress) {
    reasons.push({
      code: 'address',
      reason: `送貨地址不符：ClickUp「${clipText(clickup.address)}」，WooCommerce「${clipText(woo.address)}」`,
    });
  }
  const clickupPhone = comparablePhone(clickup.phone);
  const wooPhone = comparablePhone(woo.phone);
  if (clickupPhone && wooPhone && clickupPhone !== wooPhone) {
    reasons.push({
      code: 'phone',
      reason: `電話不符：ClickUp ${clipText(clickup.phone, 40)}，WooCommerce ${clipText(woo.phone, 40)}`,
    });
  }
  if (wooStatusLooksShipped(woo.status)) {
    reasons.push({
      code: 'woo_shipped',
      reason: `WooCommerce 狀態是${woo.status.trim()}，ClickUp 仍列為待寄`,
    });
  }
  return reasons;
}

export function buildWeddingShipBoard(
  clickupOrders: WeddingOrderSide[],
  wooOrders: WeddingOrderSide[],
): { days: WeddingShipDay[]; undated: WeddingShipRow[]; mismatchCount: number } {
  const wooByNumber = new Map<string, WeddingOrderSide[]>();
  for (const woo of wooOrders) {
    const key = comparableOrderNumber(woo.orderNumber);
    if (!key) continue;
    const list = wooByNumber.get(key) || [];
    list.push(woo);
    wooByNumber.set(key, list);
  }

  const dated = new Map<string, WeddingShipRow[]>();
  const undated: WeddingShipRow[] = [];
  let mismatchCount = 0;

  for (const order of clickupOrders) {
    if (!weddingOrderNeedsShip(order)) continue;
    const key = comparableOrderNumber(order.orderNumber);
    const matches = key ? wooByNumber.get(key) || [] : [];
    const mismatches = compareWeddingWithWoo(order, matches);
    if (mismatches.length) mismatchCount += 1;
    const woo = matches.length === 1 ? matches[0] : null;
    const receiptDate = normalizeIsoDate(order.receiptDate);
    const row: WeddingShipRow = {
      orderId: order.orderId,
      orderNumber: key || String(order.orderNumber || '').trim() || String(order.orderId),
      name: String(order.name || '').trim() || '—',
      status: String(order.status || '').trim() || '—',
      receiptDate,
      address: String(order.address || '').trim(),
      phone: String(order.phone || '').trim(),
      localUrl: `/orders/${order.orderId}`,
      sourceUrl: String(order.sourceUrl || ''),
      wooOrderId: woo?.orderId ?? null,
      wooOrderNumber: woo ? comparableOrderNumber(woo.orderNumber) : '',
      wooStatus: woo ? String(woo.status || '').trim() : '',
      consistent: mismatches.length === 0,
      mismatches,
    };
    if (!receiptDate) {
      undated.push(row);
      continue;
    }
    const list = dated.get(receiptDate) || [];
    list.push(row);
    dated.set(receiptDate, list);
  }

  const sortRows = (rows: WeddingShipRow[]) =>
    rows.sort((a, b) => compareOrderNumbers(a.orderNumber, b.orderNumber));

  const days = Array.from(dated.entries())
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, rows]) => ({
      date,
      heading: formatCalendarDayLabel(date, rows.length),
      rows: sortRows(rows),
    }));
  sortRows(undated);
  return { days, undated, mismatchCount };
}
