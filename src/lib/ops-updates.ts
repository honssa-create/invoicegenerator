/**
 * 營運更新及異常 — pure rules. No database and no writes to Woo or ClickUp.
 *
 * Target ship date = Woo 收貨日 (delivery / receipt date) minus OPS_TARGET_SHIP_OFFSET_DAYS.
 * Vanessa's note 「如早一個仲未寄出就要置頂」 is read as "ship the day before the delivery
 * date". That offset is not locked. It is NOT the other ops rule
 * (latest ship = arrival date minus 2 days).
 *
 * OPS_OVERDUE_CUTOFF_HOUR is an unconfirmed in-page highlight only. Nothing is emailed,
 * webhooked, or sent to WhatsApp.
 */

import { addCalendarDays } from './wedding-gift-confirmation';

/** Days subtracted from the Woo delivery / 收貨日 to get the target ship date. */
export const OPS_TARGET_SHIP_OFFSET_DAYS = 1;

/**
 * Unconfirmed afternoon cutoff in Asia/Hong_Kong. After this hour, today's still-unshipped
 * orders are highlighted red on the page. No outbound alert is sent.
 */
export const OPS_OVERDUE_CUTOFF_HOUR = 16;

export const OPS_TIMEZONE = 'Asia/Hong_Kong';

/** Unshipped online orders further ahead than this are left off the working ship table. */
export const OPS_SHIP_LIST_HORIZON_DAYS = 21;

/** Recent ClickUp 回禮 orders shown as 新訂單 until a sync event exists for them. */
export const OPS_GIFT_NEW_WINDOW_DAYS = 14;

/**
 * Nestiee statuses that mean Woo has already moved the order to shipped / completed.
 * Matches `mapNestieeWooStatus` (`shipped`, `wc-shipped` → shipped; completed / delivered → completed).
 */
export const OPS_NESTIEE_SHIPPED_STATUSES = ['shipped', 'completed'] as const;

export const OPS_PAGE_PATH = '/ops-updates';

export const GIFT_QTY_FIELDS = [
  { key: 'qty_rock_sugar', label: '冰糖' },
  { key: 'qty_osmanthus', label: '桂花' },
  { key: 'qty_red_date', label: '紅棗' },
] as const;

const TRACKING_PLUGIN_KEY = '_wc_shipment_tracking_items';

export interface HkClock {
  ymd: string;
  hour: number;
  minute: number;
}

export function hkClock(now: Date = new Date()): HkClock {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: OPS_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value || '';
  let hour = Number(pick('hour'));
  if (!Number.isFinite(hour) || hour === 24) hour = 0;
  return {
    ymd: `${pick('year')}-${pick('month')}-${pick('day')}`,
    hour,
    minute: Number(pick('minute')) || 0,
  };
}

export function normalizeIsoDate(raw: unknown): string {
  const s = String(raw ?? '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (!m) return '';
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return '';
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function parseOpsMonth(raw: string | null | undefined, today: string): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(String(raw || '').trim());
  if (m) {
    const month = Number(m[2]);
    const year = Number(m[1]);
    if (month >= 1 && month <= 12 && year >= 2000 && year <= 2100) return { year, month };
  }
  const todayIso = normalizeIsoDate(today);
  if (todayIso) return { year: Number(todayIso.slice(0, 4)), month: Number(todayIso.slice(5, 7)) };
  return { year: 1970, month: 1 };
}

export function monthBounds(year: number, month: number): { start: string; end: string } {
  const start = `${year}-${String(month).padStart(2, '0')}-01`;
  const next = month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
  return { start, end: addCalendarDays(next, -1) };
}

/** Delivery-date window that can produce a target ship date inside the month. */
export function deliveryWindowForShipMonth(year: number, month: number, offsetDays = OPS_TARGET_SHIP_OFFSET_DAYS): {
  from: string;
  to: string;
} {
  const { start, end } = monthBounds(year, month);
  return {
    from: addCalendarDays(start, -Math.abs(offsetDays) - 2),
    to: addCalendarDays(end, Math.abs(offsetDays) + 2),
  };
}

export function resolveTargetShipDate(
  fields: Record<string, unknown> | null | undefined,
  dueColumn: string | null | undefined,
  offsetDays: number = OPS_TARGET_SHIP_OFFSET_DAYS,
): { deliveryDate: string; targetShipDate: string; overridden: boolean } {
  const bag = fields || {};
  const deliveryDate =
    normalizeIsoDate(bag.due_date) ||
    normalizeIsoDate(bag.client_delivery_date) ||
    normalizeIsoDate(dueColumn);
  const override = normalizeIsoDate(bag.ops_target_ship_date);
  if (override) return { deliveryDate, targetShipDate: override, overridden: true };
  if (!deliveryDate) return { deliveryDate: '', targetShipDate: '', overridden: false };
  return {
    deliveryDate,
    targetShipDate: addCalendarDays(deliveryDate, -offsetDays),
    overridden: false,
  };
}

export function isNestieeShippedStatus(status: string | null | undefined): boolean {
  const s = String(status || '').trim().toLowerCase();
  return (OPS_NESTIEE_SHIPPED_STATUSES as readonly string[]).includes(s);
}

/** Waybill present, but the synced Woo status is not shipped / completed. */
export function isWaybillStatusAnomaly(input: { waybill?: string | null; status?: string | null }): boolean {
  return Boolean(String(input.waybill || '').trim()) && !isNestieeShippedStatus(input.status);
}

export function isAfternoonCutoffReached(hour: number, cutoff: number = OPS_OVERDUE_CUTOFF_HOUR): boolean {
  return hour >= cutoff;
}

/**
 * Red highlight. A target ship date before today is already late.
 * Today's unshipped orders turn red only at the cutoff.
 */
export function isOverdueUnshipped(input: {
  targetShipDate: string;
  status?: string | null;
  today: string;
  hour: number;
  cutoff?: number;
}): boolean {
  if (!input.targetShipDate || isNestieeShippedStatus(input.status)) return false;
  if (input.targetShipDate < input.today) return true;
  if (input.targetShipDate === input.today && isAfternoonCutoffReached(input.hour, input.cutoff)) return true;
  return false;
}

export function formatSlashDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}/${Number(m[3])}`;
}

export function formatMonthDay(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  return `${Number(m[2])}月${Number(m[3])}日`;
}

export function formatCalendarDayLabel(iso: string, count: number): string {
  return `${formatMonthDay(iso)}（${count}單）`;
}

export function formatRescheduleLine(orderNumber: string, fromIso: string, toIso: string): string {
  const num = String(orderNumber || '').replace(/^#/, '').trim() || '—';
  return `[WOO改期] 訂單 #${num} 由 ${formatSlashDate(fromIso)} 改為 ${formatSlashDate(toIso)} 寄出`;
}

export function looksLikeWaybill(raw: string): boolean {
  const s = raw.trim();
  if (/^SF\d{10,}$/i.test(s)) return true;
  if (/^\d{12,22}$/.test(s)) return true;
  return false;
}

type TrackingItem = { tracking_number?: string | null };

function trackingItems(value: unknown): TrackingItem[] {
  let parsed = value;
  if (typeof parsed === 'string') {
    const text = parsed.trim();
    if (!text) return [];
    try {
      parsed = JSON.parse(text);
    } catch {
      return looksLikeWaybill(text) ? [{ tracking_number: text }] : [];
    }
  }
  return Array.isArray(parsed) ? (parsed as TrackingItem[]) : [];
}

/**
 * Read a waybill from a Woo order payload.
 * Nestiee did not previously persist one. Cupmoka already reads
 * `_wc_shipment_tracking_items`; the same plugin meta (plus a few obvious keys)
 * is what this check uses.
 */
export function extractWooWaybill(payload: Record<string, unknown> | null | undefined): string {
  if (!payload || !Array.isArray(payload.meta_data)) return '';
  const meta = payload.meta_data as { key?: string; value?: unknown }[];
  for (const row of meta) {
    if (String(row?.key || '') !== TRACKING_PLUGIN_KEY) continue;
    for (const item of trackingItems(row?.value)) {
      const n = String(item?.tracking_number || '').trim();
      if (looksLikeWaybill(n)) return n;
    }
  }
  for (const row of meta) {
    const key = String(row?.key || '');
    if (!key || key === TRACKING_PLUGIN_KEY) continue;
    if (!/(waybill|tracking_number|tracking_no)/i.test(key)) continue;
    if (typeof row?.value !== 'string') continue;
    const n = row.value.trim();
    if (looksLikeWaybill(n)) return n;
  }
  return '';
}

/** Prefer the Woo-synced waybill, then a local SF Express `tracking_no` that looks real. */
export function nestieeWaybill(fields: Record<string, unknown> | null | undefined): string {
  const bag = fields || {};
  const fromWoo = String(bag.woo_waybill || '').trim();
  if (looksLikeWaybill(fromWoo)) return fromWoo;
  const local = String(bag.tracking_no || '').trim();
  return looksLikeWaybill(local) ? local : '';
}

export function clickUpTaskUrl(taskId: string, explicit?: string | null): string {
  const given = String(explicit || '').trim();
  if (/^https?:\/\//i.test(given)) return given;
  const id = String(taskId || '').trim();
  return id ? `https://app.clickup.com/t/${encodeURIComponent(id)}` : '';
}

/** Classic and HPOS both accept this admin edit URL on current Woo. */
export function wooOrderAdminUrl(storeUrl: string, wooOrderId: string): string {
  const base = String(storeUrl || '').replace(/\/$/, '');
  const id = String(wooOrderId || '').trim();
  if (!base || !id) return '';
  return `${base}/wp-admin/admin.php?page=wc-orders&action=edit&id=${encodeURIComponent(id)}`;
}

function canonQty(value: unknown): string {
  const s = String(value ?? '').trim();
  if (!s) return '';
  const n = Number(s);
  return Number.isFinite(n) ? String(n) : s;
}

function normAddress(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export interface GiftUpdateDraft {
  tag: '新訂單' | '改數量' | '改地址';
  headline: string;
  /** Stable per order + resulting value, so a repeat sync does not insert again. */
  signature: string;
}

export function buildWeddingGiftUpdateEvents(input: {
  inserted: boolean;
  previousAddress?: string | null;
  nextAddress?: string | null;
  previousFields?: Record<string, unknown> | null;
  nextFields?: Record<string, unknown> | null;
}): GiftUpdateDraft[] {
  if (input.inserted) {
    return [{ tag: '新訂單', headline: '新回禮訂單', signature: 'new' }];
  }
  const out: GiftUpdateDraft[] = [];
  const prev = input.previousFields || {};
  const next = input.nextFields || {};
  const qtyBits: string[] = [];
  const qtySig: string[] = [];
  for (const field of GIFT_QTY_FIELDS) {
    const before = canonQty(prev[field.key]);
    const after = canonQty(next[field.key]);
    if (before === after) continue;
    qtyBits.push(`${field.label} ${before || '0'}→${after || '0'}樽`);
    qtySig.push(`${field.key}:${after}`);
  }
  if (qtyBits.length) {
    out.push({ tag: '改數量', headline: qtyBits.join('、'), signature: qtySig.join('|') });
  }
  const beforeAddr = normAddress(String(input.previousAddress || ''));
  const afterAddr = normAddress(String(input.nextAddress || ''));
  if (beforeAddr !== afterAddr) {
    const headline = afterAddr ? `地址改為：${afterAddr}` : `地址已清除（原：${beforeAddr}）`;
    out.push({ tag: '改地址', headline, signature: afterAddr || 'cleared' });
  }
  return out;
}

export type OpsBoardFilter = 'all' | 'gift' | 'woo';
export type OpsTone = 'today' | 'tomorrow' | 'overdue' | 'change' | 'plain';

export interface OpsSourceOrder {
  id: number;
  orderNumber: string;
  externalId: string;
  name: string;
  status: string;
  notes: string;
  deliveryDate: string;
  targetShipDate: string;
  targetOverridden: boolean;
  waybill: string;
  createdDate: string;
  sourceUrl: string;
  /** True when a nestiee sync has written `woo_waybill` (even if blank). */
  waybillSynced: boolean;
}

export interface OpsStoredEvent {
  id: number;
  orderId: number | null;
  tag: string;
  orderNumber: string;
  customerName: string;
  eventDate: string;
  /** HH:MM in Asia/Hong_Kong when the row stored a clock time. Empty when only a date exists. */
  eventTime?: string;
  headline: string;
  sourceUrl: string;
}

export interface OpsAnomalyRow {
  orderId: number;
  orderNumber: string;
  name: string;
  status: string;
  waybill: string;
  sourceUrl: string;
  localUrl: string;
  reason: string;
}

export interface OpsBoardRow {
  key: string;
  source: 'gift' | 'woo';
  orderId: number | null;
  orderNumber: string;
  name: string;
  date: string;
  tag: string;
  headline: string;
  sourceUrl: string;
  localUrl: string;
  tone: OpsTone;
  /** Synced Nestiee status. Gift rows leave this empty. */
  status?: string;
  /** HH:MM when the gift event stored a clock time. */
  eventTime?: string;
}

/** Clock time from a stored timestamp. A date-only value stays empty — no invented time. */
export function eventClockTime(raw: string | null | undefined): string {
  const match = String(raw || '').match(/(?:^|\s)(\d{2}):(\d{2})(?::\d{2})?/);
  if (!match) return '';
  return `${match[1]}:${match[2]}`;
}

export function formatGiftDayHeading(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return iso;
  return `${match[1]}年${Number(match[2])}月${Number(match[3])}日`;
}

/** `#W-20 Lee｜改地址｜地址改為：…` */
export function formatGiftUpdateDetail(row: {
  orderNumber?: string;
  name?: string;
  tag?: string;
  headline?: string;
}): string {
  const number = String(row.orderNumber || '').replace(/^#/, '').trim() || '—';
  const name = String(row.name || '').trim() || '—';
  const tag = String(row.tag || '').trim() || '—';
  const headline = String(row.headline || '').trim() || '—';
  return `#${number} ${name}｜${tag}｜${headline}`;
}

export function isGiftChangeTag(tag: string | null | undefined): boolean {
  return tag === '改數量' || tag === '改地址';
}

export interface GiftUpdateDay {
  date: string;
  heading: string;
  rows: OpsBoardRow[];
}

export type OpsFeedChip = 'all' | 'woo' | 'gift' | 'rule';

export interface OpsFeedReschedule {
  id: number;
  orderNumber: string;
  customerName: string;
  fromDate: string;
  toDate: string;
  createdAt: string;
}

export interface OpsFeedRow {
  key: string;
  date: string;
  time: string;
  category: 'WOO改期' | 'WEDDING' | '規則';
  tag: string;
  /** 改數量 / 改地址 stay red. New orders and the sample rule do not. */
  changed: boolean;
  orderLabel: string;
  before: string;
  after: string;
  plain: string;
  sourceUrl: string;
  sample: boolean;
}

export interface OpsFeedDay {
  date: string;
  heading: string;
  rows: OpsFeedRow[];
}

export function feedDayHeading(date: string, today: string): string {
  const pretty = formatGiftDayHeading(date);
  if (date === today) return `今日 · ${pretty}`;
  if (date === addCalendarDays(today, -1)) return `昨日 · ${pretty}`;
  return pretty;
}

export function parseGiftChange(tag: string, headline: string): { before: string; after: string; plain: string } {
  if (tag === '改數量') {
    const befores: string[] = [];
    const afters: string[] = [];
    for (const clause of headline.split('、').map((part) => part.trim()).filter(Boolean)) {
      const arrow = clause.indexOf('→');
      if (arrow < 0) {
        afters.push(clause);
        continue;
      }
      befores.push(clause.slice(0, arrow).trim());
      afters.push(clause.slice(arrow + 1).trim());
    }
    return { before: befores.join('、'), after: afters.join('、'), plain: '' };
  }
  if (tag === '改地址') {
    const cleared = /^地址已清除（原：(.+)）$/.exec(headline.trim());
    if (cleared) return { before: cleared[1].trim(), after: '已清除', plain: '' };
    const next = headline.replace(/^地址改為：/, '').trim();
    return { before: '', after: next || headline, plain: '' };
  }
  return { before: '', after: '', plain: headline.trim() || '新回禮訂單' };
}

function orderPersonLabel(orderNumber: string, customerName: string): string {
  const number = String(orderNumber || '').replace(/^#/, '').trim();
  const name = String(customerName || '').trim();
  if (number && name) return `#${number} ${name}`;
  if (number) return `#${number}`;
  return name || '—';
}

function sortFeedRows(rows: OpsFeedRow[]): OpsFeedRow[] {
  return [...rows].sort((a, b) => {
    if (a.time !== b.time) {
      if (!a.time) return 1;
      if (!b.time) return -1;
      return a.time < b.time ? 1 : -1;
    }
    return a.key < b.key ? 1 : -1;
  });
}

const RULE_SAMPLE_KEY = 'sample-rule';

/**
 * Internal update feed. Gift events and stored Woo reschedules are real rows.
 * The 規則 chip shows one labeled sample because announcements are not stored.
 */
export function buildOpsFeed(input: {
  giftRows: OpsBoardRow[];
  reschedules: OpsFeedReschedule[];
  today: string;
  chip: OpsFeedChip;
}): OpsFeedDay[] {
  const rows: OpsFeedRow[] = [];
  if (input.chip === 'all' || input.chip === 'gift') {
    for (const row of input.giftRows) {
      if (row.source !== 'gift' || !row.date) continue;
      const change = parseGiftChange(row.tag, row.headline);
      rows.push({
        key: row.key,
        date: row.date,
        time: row.eventTime || '',
        category: 'WEDDING',
        tag: row.tag,
        changed: isGiftChangeTag(row.tag),
        orderLabel: orderPersonLabel(row.orderNumber, row.name),
        before: change.before,
        after: change.after,
        plain: change.plain,
        sourceUrl: row.sourceUrl,
        sample: false,
      });
    }
  }
  if (input.chip === 'all' || input.chip === 'woo') {
    for (const row of input.reschedules) {
      const created = String(row.createdAt || '');
      const date = normalizeIsoDate(created) || normalizeIsoDate(row.toDate);
      if (!date) continue;
      rows.push({
        key: `reschedule-${row.id}`,
        date,
        time: eventClockTime(created),
        category: 'WOO改期',
        tag: '改期',
        changed: true,
        orderLabel: orderPersonLabel(row.orderNumber, row.customerName),
        before: row.fromDate ? formatSlashDate(row.fromDate) : '',
        after: row.toDate ? formatSlashDate(row.toDate) : '',
        plain: '',
        sourceUrl: '',
        sample: false,
      });
    }
  }
  if (input.chip === 'rule') {
    rows.push({
      key: RULE_SAMPLE_KEY,
      date: input.today,
      time: '',
      category: '規則',
      tag: '規則',
      changed: false,
      orderLabel: '—',
      before: '',
      after: '',
      plain: '示例：規則公告尚未儲存，這行只供看版面',
      sourceUrl: '',
      sample: true,
    });
  }

  const byDate = new Map<string, OpsFeedRow[]>();
  for (const row of rows) {
    const list = byDate.get(row.date) || [];
    list.push(row);
    byDate.set(row.date, list);
  }
  return Array.from(byDate.entries())
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, dayRows]) => ({
      date,
      heading: feedDayHeading(date, input.today),
      rows: sortFeedRows(dayRows),
    }));
}

/** Gift updates grouped by the Hong Kong calendar day of the event, newest day first. */
export function groupGiftUpdatesByDay(rows: OpsBoardRow[]): GiftUpdateDay[] {
  const gift = rows.filter((row) => row.source === 'gift' && row.date);
  const byDate = new Map<string, OpsBoardRow[]>();
  for (const row of gift) {
    const list = byDate.get(row.date) || [];
    list.push(row);
    byDate.set(row.date, list);
  }
  return Array.from(byDate.entries())
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([date, dayRows]) => ({
      date,
      heading: formatGiftDayHeading(date),
      rows: [...dayRows].sort((a, b) => {
        const timeA = a.eventTime || '';
        const timeB = b.eventTime || '';
        if (timeA !== timeB) {
          if (!timeA) return 1;
          if (!timeB) return -1;
          return timeA < timeB ? 1 : -1;
        }
        return a.key < b.key ? 1 : -1;
      }),
    }));
}

/**
 * Stored Nestiee statuses from `mapNestieeWooStatus`. Draft, cancelled, and refunded
 * are dropped at ingest, so they are not options.
 * Default 處理中 is `processing` — Vanessa: 處理中 equals not yet shipped.
 */
export const OPS_ONLINE_STATUS_OPTIONS = [
  { id: 'processing', label: '處理中', storedStatus: 'processing' },
  { id: 'pending payment', label: '待付款', storedStatus: 'pending payment' },
  { id: 'on-hold', label: '保留', storedStatus: 'on-hold' },
  { id: 'shipped', label: '已出貨', storedStatus: 'shipped' },
  { id: 'completed', label: '已完成', storedStatus: 'completed' },
] as const;

export type OpsOnlineStatusFilter = 'all' | (typeof OPS_ONLINE_STATUS_OPTIONS)[number]['id'];

export const OPS_ONLINE_STATUS_DEFAULT: OpsOnlineStatusFilter = 'processing';

export function matchesOnlineStatus(
  status: string | null | undefined,
  filter: OpsOnlineStatusFilter,
): boolean {
  if (filter === 'all') return true;
  return String(status || '').trim().toLowerCase() === filter;
}

export interface OpsWooRow {
  orderId: number;
  orderNumber: string;
  name: string;
  deliveryDate: string;
  targetShipDate: string;
  notes: string;
  status: string;
  sourceUrl: string;
  localUrl: string;
  pinned: boolean;
  overdue: boolean;
  tone: OpsTone;
}

export interface OpsCalendarDay {
  date: string;
  inMonth: boolean;
  day: number;
  count: number;
  label: string;
  isToday: boolean;
  isTomorrow: boolean;
}

export interface OpsPageModel {
  today: string;
  tomorrow: string;
  hour: number;
  cutoffHour: number;
  shipOffsetDays: number;
  summary: { todayShip: number; tomorrowShip: number; anomalies: number; giftUpdates: number };
  anomalies: OpsAnomalyRow[];
  board: OpsBoardRow[];
  wooOrders: OpsWooRow[];
  calendar: { year: number; month: number; days: OpsCalendarDay[] };
  waybillSyncSeen: boolean;
  nestieeConfigured: boolean;
  clickupConfigured: boolean;
  nestieeLastSync: string | null;
  clickupLastSync: string | null;
}

export function filterBoardRows(rows: OpsBoardRow[], filter: OpsBoardFilter): OpsBoardRow[] {
  if (filter === 'gift') return rows.filter((row) => row.source === 'gift');
  if (filter === 'woo') return rows.filter((row) => row.source === 'woo');
  return rows;
}

export interface OpsSummaryPart {
  label: string;
  value: number;
  unit: '單' | '項';
}

/**
 * Page-level category. 回禮 has no anomaly rule, so that focus hides Woo anomalies
 * and the online-only sections (ship table, calendar, reschedule log).
 */
export function scopeOpsDashboard(
  model: Pick<OpsPageModel, 'anomalies' | 'board' | 'summary' | 'wooOrders'>,
  filter: OpsBoardFilter,
  onlineStatus: OpsOnlineStatusFilter = OPS_ONLINE_STATUS_DEFAULT,
): {
  anomalies: OpsAnomalyRow[];
  explainWooAnomaly: boolean;
  board: OpsBoardRow[];
  /** Online rows for the flat 更新一覽. Gift rows are not repeated here. */
  onlineBoard: OpsBoardRow[];
  giftDays: GiftUpdateDay[];
  wooOrders: OpsWooRow[];
  showWooSections: boolean;
  showGiftDaily: boolean;
  summaryParts: OpsSummaryPart[];
} {
  const wooBoard = model.board.filter((row) => row.source !== 'woo' || matchesOnlineStatus(row.status, onlineStatus));
  const board = filterBoardRows(wooBoard, filter);
  const onlineBoard = board.filter((row) => row.source === 'woo');
  const giftDays = filter === 'woo' ? [] : groupGiftUpdatesByDay(board);
  const wooOrders = model.wooOrders.filter((row) => matchesOnlineStatus(row.status, onlineStatus));
  const anomalies =
    filter === 'gift' ? [] : model.anomalies.filter((row) => matchesOnlineStatus(row.status, onlineStatus));
  if (filter === 'gift') {
    return {
      anomalies,
      explainWooAnomaly: false,
      board,
      onlineBoard,
      giftDays,
      wooOrders,
      showWooSections: false,
      showGiftDaily: true,
      summaryParts: [
        { label: '回禮更新', value: board.length, unit: '項' },
        { label: '異常', value: 0, unit: '單' },
      ],
    };
  }
  const summaryParts: OpsSummaryPart[] = [
    { label: '今日要寄', value: wooOrders.filter((row) => row.pinned).length, unit: '單' },
    { label: '明日要寄', value: board.filter((row) => row.tag === '明日要寄').length, unit: '單' },
    { label: '異常', value: anomalies.length, unit: '單' },
  ];
  if (filter !== 'woo') {
    summaryParts.push({
      label: '回禮更新',
      value: board.filter((row) => row.source === 'gift').length,
      unit: '項',
    });
  }
  return {
    anomalies,
    explainWooAnomaly: true,
    board,
    onlineBoard,
    giftDays,
    wooOrders,
    showWooSections: true,
    showGiftDaily: filter !== 'woo',
    summaryParts,
  };
}

function localUrl(orderId: number | null): string {
  return orderId ? `/orders/${orderId}` : '';
}

function toneForTarget(target: string, status: string, today: string, tomorrow: string, hour: number): OpsTone {
  if (isOverdueUnshipped({ targetShipDate: target, status, today, hour })) return 'overdue';
  if (target === today) return 'today';
  if (target === tomorrow) return 'tomorrow';
  return 'plain';
}

export function buildOpsPageModel(input: {
  wooOrders: OpsSourceOrder[];
  giftRecent: OpsSourceOrder[];
  events: OpsStoredEvent[];
  today: string;
  hour: number;
  month: { year: number; month: number };
  nestieeConfigured: boolean;
  clickupConfigured: boolean;
  nestieeLastSync?: string | null;
  clickupLastSync?: string | null;
  shipOffsetDays?: number;
  horizonDays?: number;
  giftWindowDays?: number;
}): OpsPageModel {
  const today = normalizeIsoDate(input.today) || input.today;
  const tomorrow = addCalendarDays(today, 1);
  const hour = input.hour;
  const horizon = input.horizonDays ?? OPS_SHIP_LIST_HORIZON_DAYS;
  const horizonEnd = addCalendarDays(today, horizon);
  const giftSince = addCalendarDays(today, -(input.giftWindowDays ?? OPS_GIFT_NEW_WINDOW_DAYS));
  const { start: monthStart, end: monthEnd } = monthBounds(input.month.year, input.month.month);

  const anomalies: OpsAnomalyRow[] = [];
  for (const order of input.wooOrders) {
    if (!isWaybillStatusAnomaly({ waybill: order.waybill, status: order.status })) continue;
    anomalies.push({
      orderId: order.id,
      orderNumber: order.orderNumber,
      name: order.name,
      status: order.status || '—',
      waybill: order.waybill,
      sourceUrl: order.sourceUrl,
      localUrl: localUrl(order.id),
      reason: `已有運單 ${order.waybill}，狀態仍是 ${order.status || '未更新'}，未改為已寄出`,
    });
  }
  anomalies.sort((a, b) => a.orderNumber.localeCompare(b.orderNumber, 'en'));

  const wooTable: OpsWooRow[] = [];
  for (const order of input.wooOrders) {
    if (!order.targetShipDate || order.targetShipDate > horizonEnd) continue;
    const shipped = isNestieeShippedStatus(order.status);
    const tone = toneForTarget(order.targetShipDate, order.status, today, tomorrow, hour);
    wooTable.push({
      orderId: order.id,
      orderNumber: order.orderNumber,
      name: order.name,
      deliveryDate: order.deliveryDate,
      targetShipDate: order.targetShipDate,
      notes: order.notes,
      status: order.status,
      sourceUrl: order.sourceUrl,
      localUrl: localUrl(order.id),
      pinned: order.targetShipDate === today && !shipped,
      overdue: tone === 'overdue',
      tone,
    });
  }
  wooTable.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (a.targetShipDate !== b.targetShipDate) return a.targetShipDate < b.targetShipDate ? -1 : 1;
    return a.orderNumber.localeCompare(b.orderNumber, 'en');
  });

  const board: OpsBoardRow[] = [];
  for (const order of input.wooOrders) {
    if (isNestieeShippedStatus(order.status)) continue;
    if (order.targetShipDate !== today && order.targetShipDate !== tomorrow) continue;
    const tone = toneForTarget(order.targetShipDate, order.status, today, tomorrow, hour);
    const todayRow = order.targetShipDate === today;
    board.push({
      key: `woo-${todayRow ? 'today' : 'tomorrow'}-${order.id}`,
      source: 'woo',
      orderId: order.id,
      orderNumber: order.orderNumber,
      name: order.name,
      date: order.targetShipDate,
      tag: todayRow ? '今日要寄' : '明日要寄',
      headline: tone === 'overdue' ? '已過寄出時間，仍未寄出' : todayRow ? '今日要寄出' : '明日要寄出',
      sourceUrl: order.sourceUrl,
      localUrl: localUrl(order.id),
      tone,
      status: order.status,
    });
  }

  const giftNewIds = new Set<number>();
  for (const event of input.events) {
    if (event.tag === '新訂單' && event.orderId) giftNewIds.add(event.orderId);
    const tone: OpsTone = event.tag === '改數量' || event.tag === '改地址' ? 'change' : 'plain';
    board.push({
      key: `event-${event.id}`,
      source: 'gift',
      orderId: event.orderId,
      orderNumber: event.orderNumber,
      name: event.customerName,
      date: event.eventDate,
      tag: event.tag,
      headline: event.headline,
      sourceUrl: event.sourceUrl,
      localUrl: localUrl(event.orderId),
      tone,
      eventTime: event.eventTime || '',
    });
  }
  for (const order of input.giftRecent) {
    if (giftNewIds.has(order.id)) continue;
    const created = normalizeIsoDate(order.createdDate);
    if (!created || created < giftSince || created > today) continue;
    board.push({
      key: `gift-new-${order.id}`,
      source: 'gift',
      orderId: order.id,
      orderNumber: order.orderNumber,
      name: order.name,
      date: created,
      tag: '新訂單',
      headline: '新回禮訂單',
      sourceUrl: order.sourceUrl,
      localUrl: localUrl(order.id),
      tone: 'plain',
    });
  }

  board.sort((a, b) => {
    const rank = (row: OpsBoardRow) => (row.tag === '今日要寄' ? 0 : row.tag === '明日要寄' ? 1 : 2);
    const d = rank(a) - rank(b);
    if (d !== 0) return d;
    if (a.date !== b.date) return a.date < b.date ? 1 : -1;
    return a.key < b.key ? 1 : -1;
  });

  const counts = new Map<string, number>();
  for (const order of input.wooOrders) {
    const day = order.targetShipDate;
    if (!day || day < monthStart || day > monthEnd) continue;
    counts.set(day, (counts.get(day) || 0) + 1);
  }

  const first = new Date(Date.UTC(input.month.year, input.month.month - 1, 1));
  const lead = (first.getUTCDay() + 6) % 7;
  const daysInMonth = Number(monthEnd.slice(8, 10));
  const days: OpsCalendarDay[] = [];
  for (let i = 0; i < lead; i += 1) {
    days.push({ date: '', inMonth: false, day: 0, count: 0, label: '', isToday: false, isTomorrow: false });
  }
  for (let day = 1; day <= daysInMonth; day += 1) {
    const date = `${input.month.year}-${String(input.month.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const count = counts.get(date) || 0;
    days.push({
      date,
      inMonth: true,
      day,
      count,
      label: count > 0 ? formatCalendarDayLabel(date, count) : '',
      isToday: date === today,
      isTomorrow: date === tomorrow,
    });
  }
  while (days.length % 7 !== 0) {
    days.push({ date: '', inMonth: false, day: 0, count: 0, label: '', isToday: false, isTomorrow: false });
  }

  const giftUpdates = board.filter((row) => row.source === 'gift').length;
  return {
    today,
    tomorrow,
    hour,
    cutoffHour: OPS_OVERDUE_CUTOFF_HOUR,
    shipOffsetDays: input.shipOffsetDays ?? OPS_TARGET_SHIP_OFFSET_DAYS,
    summary: {
      todayShip: wooTable.filter((row) => row.pinned).length,
      tomorrowShip: board.filter((row) => row.tag === '明日要寄').length,
      anomalies: anomalies.length,
      giftUpdates,
    },
    anomalies,
    board,
    wooOrders: wooTable,
    calendar: { year: input.month.year, month: input.month.month, days },
    waybillSyncSeen: input.wooOrders.some((order) => order.waybillSynced),
    nestieeConfigured: input.nestieeConfigured,
    clickupConfigured: input.clickupConfigured,
    nestieeLastSync: input.nestieeLastSync ?? null,
    clickupLastSync: input.clickupLastSync ?? null,
  };
}
