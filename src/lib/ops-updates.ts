/**
 * 營運更新及異常 — pure rules. No database and no writes to Woo or ClickUp.
 *
 * 今日送貨 / 明日送貨 use the order delivery date (客人送貨日期 / 收貨日) itself.
 * OPS_TARGET_SHIP_OFFSET_DAYS is 0, so that date is not shifted back a day.
 * A staff `ops_target_ship_date` still wins. This is not the kitchen / 燉燕窩
 * rule (latest ship = arrival date minus 2 days).
 *
 * OPS_OVERDUE_CUTOFF_HOUR is an unconfirmed in-page highlight only. Nothing is emailed,
 * webhooked, or sent to WhatsApp.
 */

import { addCalendarDays } from './wedding-gift-confirmation';

/**
 * Days subtracted from the delivery date for 今日送貨 / 明日送貨.
 * Zero marks the delivery date itself. A caller may still pass another offset.
 */
export const OPS_TARGET_SHIP_OFFSET_DAYS = 0;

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

function bottleCount(value: unknown): number {
  const n = Number(String(value ?? '').trim());
  return Number.isFinite(n) ? n : 0;
}

/** Whole bottles stay integers; other values keep up to 3 decimal places. */
function formatBottleCount(n: number): string {
  if (!Number.isFinite(n)) return '0';
  const rounded = Math.round(n * 1000) / 1000;
  if (Object.is(rounded, -0)) return '0';
  return Number.isInteger(rounded) ? String(rounded) : String(rounded);
}

/** Client order bottles: 冰糖 + 桂花 + 紅棗. Unchanged flavors still count. */
export function giftBottleTotal(fields: Record<string, unknown> | null | undefined): number {
  const bag = fields || {};
  return GIFT_QTY_FIELDS.reduce((sum, field) => sum + bottleCount(bag[field.key]), 0);
}

/**
 * Colleague-facing quantity line for a new sync.
 * `加單 20樽（60→80）、45g：桂花 50→70` — the parentheses are the order total,
 * not the single flavor that changed. Size is included only when `bottle_capacity` is set.
 */
export function formatGiftQuantityHeadline(
  previousFields: Record<string, unknown> | null | undefined,
  nextFields: Record<string, unknown> | null | undefined,
): string {
  const prev = previousFields || {};
  const next = nextFields || {};
  const beforeTotal = giftBottleTotal(prev);
  const afterTotal = giftBottleTotal(next);
  const delta = afterTotal - beforeTotal;
  const flavorBits: string[] = [];
  for (const field of GIFT_QTY_FIELDS) {
    const before = canonQty(prev[field.key]);
    const after = canonQty(next[field.key]);
    if (before === after) continue;
    flavorBits.push(`${field.label} ${before || '0'}→${after || '0'}`);
  }
  const beforeCap = String(prev.bottle_capacity ?? '').trim();
  const afterCap = String(next.bottle_capacity ?? '').trim();
  const detail: string[] = [];
  if (beforeCap !== afterCap && (beforeCap || afterCap)) {
    detail.push(`容量 ${beforeCap || '—'}→${afterCap || '—'}`);
  }
  if (flavorBits.length) {
    const flavors = flavorBits.join('、');
    const prefix = beforeCap === afterCap ? afterCap : '';
    detail.push(prefix ? `${prefix}：${flavors}` : flavors);
  }
  const breakdown = detail.join('、');
  if (delta > 0) {
    const head = `加單 ${formatBottleCount(delta)}樽（${formatBottleCount(beforeTotal)}→${formatBottleCount(afterTotal)}）`;
    return breakdown ? `${head}、${breakdown}` : head;
  }
  if (delta < 0) {
    const head = `減單 ${formatBottleCount(Math.abs(delta))}樽（${formatBottleCount(beforeTotal)}→${formatBottleCount(afterTotal)}）`;
    return breakdown ? `${head}、${breakdown}` : head;
  }
  if (breakdown) return `改數量 ${breakdown}（總數仍 ${formatBottleCount(afterTotal)}樽）`;
  return '';
}

function normAddress(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export interface GiftUpdateDraft {
  tag: '新訂單' | '改數量' | '改地址' | '地址更新';
  headline: string;
  /** Stable per order + resulting value, so a repeat sync does not insert again. */
  signature: string;
  /**
   * Conflict key tag. Address events keep `改地址` so a repeat sync of an
   * address already stored under that tag does not insert a second row.
   */
  dedupeTag?: string;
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
  const qtySig: string[] = [];
  for (const field of GIFT_QTY_FIELDS) {
    const before = canonQty(prev[field.key]);
    const after = canonQty(next[field.key]);
    if (before === after) continue;
    qtySig.push(`${field.key}:${after}`);
  }
  if (qtySig.length) {
    const headline = formatGiftQuantityHeadline(prev, next);
    if (headline) out.push({ tag: '改數量', headline, signature: qtySig.join('|') });
  }
  const beforeAddr = normAddress(String(input.previousAddress || ''));
  const afterAddr = normAddress(String(input.nextAddress || ''));
  if (beforeAddr !== afterAddr) {
    const shownBefore = trimAddressDetail(beforeAddr);
    const shownAfter = trimAddressDetail(afterAddr);
    if (shownBefore !== shownAfter) {
      // A blank previous street is a first fill. A different previous street is 改地址.
      // Historical rows only stored `地址改為：` plus the new text, so they cannot be reclassified.
      const firstFill = !shownBefore && Boolean(shownAfter);
      const headline = !shownAfter
        ? `改地址：${shownBefore || beforeAddr} → 已清除`
        : firstFill
          ? `地址更新：${shownAfter}`
          : `改地址：${shownBefore} → ${shownAfter}`;
      out.push({
        tag: firstFill ? '地址更新' : '改地址',
        headline,
        signature: afterAddr || 'cleared',
        dedupeTag: '改地址',
      });
    }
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
  /** Delivery date, or a staff ops_target_ship_date. Empty when neither is set. */
  shipDate?: string;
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

export interface OpsFeedLine {
  key: string;
  time: string;
  /** Chip label: 新訂單, 加單, 改地址, and the other stored types already on this page. */
  tag: string;
  text: string;
  /** Quantity line: #c00, font-weight 700. */
  emphasize: boolean;
}

export interface OpsFeedRow {
  key: string;
  date: string;
  /** Latest HH:MM, or earliest–latest when this order has more than one clock time that day. */
  time: string;
  category: 'WOO改期' | 'WEDDING' | '規則';
  /** Distinct tags for the day, in the order the changes are read. */
  tags: string[];
  lines: OpsFeedLine[];
  orderLabel: string;
  sourceUrl: string;
  sample: boolean;
  /** Delivery date, or a staff override. Empty rows are not marked 今日送貨 / 明日送貨. */
  shipDate: string;
}

/**
 * Tag colors for the updates board. 新訂單 / 加單 / 改地址 are the colleague-facing set.
 * 改期 and 要改單 are already stored event types on this page, so they get a chip too.
 * 改數量 is the stored type for a bottle decrease (the line itself says 減單).
 */
export const OPS_UPDATE_TAG_COLOR: Record<string, string> = {
  新訂單: '#2E7D32',
  加單: '#c00',
  改地址: '#1565C0',
  /** First time an address is filled in. Indigo, not the 改地址 blue. */
  地址更新: '#283593',
  改期: '#0F766E',
  要改單: '#6D4C41',
  改數量: '#AD1457',
  /** Flavor confirmation. Purple, clear of green / red / blue / teal / brown / magenta. */
  味道確認: '#5E35B1',
  /** Payment recorded into the accounts. Orange, clear of red, amber, and brown. */
  入帳: '#EF6C00',
  規則: '#B45309',
};

/** Red bold quantity line. Same #c00 / 700 the 加單 chip uses. */
export const OPS_QUANTITY_TEXT_STYLE = { color: '#c00', fontWeight: 700 } as const;

export function opsUpdateTagStyle(tag: string): { color: string; backgroundColor: string } {
  const color = OPS_UPDATE_TAG_COLOR[tag] || '#374151';
  return { color, backgroundColor: hexToRgba(color, 0.12) };
}

/** Chip order on the filter bar. Only tags that appear in the loaded feed are shown. */
export const OPS_FEED_TAG_ORDER = [
  '新訂單',
  '加單',
  '改地址',
  '地址更新',
  '改期',
  '要改單',
  '改數量',
  '味道確認',
  '入帳',
  '規則',
] as const;

export interface OpsTagFilterChip {
  tag: string;
  count: number;
}

function feedRows(days: OpsFeedDay[]): OpsFeedRow[] {
  const rows: OpsFeedRow[] = [];
  for (const day of days) rows.push(...day.rows);
  return rows;
}

/** Row counts for 全部 plus each tag that appears. A grouped row counts once per tag it carries. */
export function opsFeedTagChips(days: OpsFeedDay[]): OpsTagFilterChip[] {
  const rows = feedRows(days);
  const counts = new Map<string, number>();
  for (const row of rows) {
    const seen = new Set<string>();
    for (const tag of row.tags) {
      if (!tag || seen.has(tag)) continue;
      seen.add(tag);
      counts.set(tag, (counts.get(tag) || 0) + 1);
    }
  }
  const chips: OpsTagFilterChip[] = [{ tag: '全部', count: rows.length }];
  const known = new Set<string>(OPS_FEED_TAG_ORDER);
  for (const tag of OPS_FEED_TAG_ORDER) {
    const count = counts.get(tag);
    if (count) chips.push({ tag, count });
  }
  const extra = Array.from(counts.keys())
    .filter((tag) => !known.has(tag))
    .sort();
  for (const tag of extra) chips.push({ tag, count: counts.get(tag) || 0 });
  return chips;
}

/** Empty selection, or 全部, shows every row. Otherwise a row matches if it has any selected tag. */
export function filterOpsFeedByTags(days: OpsFeedDay[], selected: string[]): OpsFeedDay[] {
  const tags = selected.map((tag) => tag.trim()).filter((tag) => tag && tag !== '全部' && tag !== 'all');
  if (!tags.length) return days;
  const want = new Set(tags);
  const filtered: OpsFeedDay[] = [];
  for (const day of days) {
    const rows = day.rows.filter((row) => row.tags.some((tag) => want.has(tag)));
    if (rows.length) filtered.push({ ...day, rows });
  }
  return filtered;
}

/** Click 全部 to clear. Click a tag to add or remove it. An empty result means 全部. */
export function toggleOpsTagFilter(selected: string[], tag: string): string[] {
  const name = tag.trim();
  if (!name || name === '全部' || name === 'all') return [];
  if (selected.includes(name)) return selected.filter((item) => item !== name);
  return [...selected, name];
}

/** `tags` query. Blank, `all`, or `全部` means every row. */
export function parseOpsTagFilter(raw: string | null | undefined): string[] {
  const text = String(raw || '').trim();
  if (!text || text === 'all' || text === '全部') return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of text.split(',')) {
    const tag = part.trim();
    if (!tag || tag === '全部' || tag === 'all' || seen.has(tag)) continue;
    seen.add(tag);
    tags.push(tag);
  }
  return tags;
}

export function formatOpsTagQuery(selected: string[]): string {
  const tags = parseOpsTagFilter(selected.join(','));
  return tags.join(',');
}

export type OpsShipFocus = 'today' | 'tomorrow';

export const OPS_SHIP_FOCUS_LABEL: Record<OpsShipFocus, string> = {
  today: '今日送貨',
  tomorrow: '明日送貨',
};

/**
 * Delivery date (or a staff override) against the Hong Kong calendar day.
 * No date means no callout. `today` is already an Asia/Hong_Kong YYYY-MM-DD (see `hkClock`).
 */
export function opsShipWindow(shipDate: string | null | undefined, today: string): '' | OpsShipFocus {
  const day = normalizeIsoDate(shipDate);
  const hkToday = normalizeIsoDate(today);
  if (!day || !hkToday) return '';
  if (day === hkToday) return 'today';
  if (day === addCalendarDays(hkToday, 1)) return 'tomorrow';
  return '';
}

export function opsShipFocusCounts(days: OpsFeedDay[], today: string): Record<OpsShipFocus, number> {
  const counts = { today: 0, tomorrow: 0 };
  for (const row of feedRows(days)) {
    const window = opsShipWindow(row.shipDate, today);
    if (window) counts[window] += 1;
  }
  return counts;
}

/** Match the visible order label only: `#10558 KARMA NG` matches `10558`, `#10558`, or `karma ng`. */
export function matchesOpsOrderQuery(orderLabel: string, query: string): boolean {
  const q = query.trim().toLowerCase().replace(/^#+/, '');
  if (!q) return true;
  const label = String(orderLabel || '').toLowerCase();
  const stripped = label.replace(/^#/, '');
  return label.includes(query.trim().toLowerCase()) || stripped.includes(q);
}

export function parseOpsShipFocus(raw: string | null | undefined): OpsShipFocus[] {
  const out: OpsShipFocus[] = [];
  for (const part of String(raw || '').split(',')) {
    const token = part.trim();
    if ((token === 'today' || token === 'tomorrow') && !out.includes(token)) out.push(token);
  }
  return out;
}

export function toggleOpsShipFocus(selected: OpsShipFocus[], focus: OpsShipFocus): OpsShipFocus[] {
  if (selected.includes(focus)) return selected.filter((item) => item !== focus);
  return [...selected, focus];
}

/** Inclusive Hong Kong calendar-day range for the update feed (`YYYY-MM-DD`). */
export interface OpsDateFilter {
  from: string;
  to: string;
}

export function opsDateFilterActive(filter: OpsDateFilter | null | undefined): boolean {
  return Boolean(filter?.from);
}

/** `from` / `to` query params. Blank means no date filter. A lone `from` is a single day. */
export function parseOpsDateFilter(
  fromRaw: string | null | undefined,
  toRaw: string | null | undefined,
): OpsDateFilter | null {
  const from = normalizeIsoDate(fromRaw);
  const to = normalizeIsoDate(toRaw);
  if (!from && !to) return null;
  const start = from || to;
  const end = to || from || start;
  if (!start) return null;
  if (start <= end) return { from: start, to: end };
  return { from: end, to: start };
}

export function formatOpsDateFromQuery(filter: OpsDateFilter | null | undefined): string {
  return opsDateFilterActive(filter) ? filter!.from : '';
}

export function formatOpsDateToQuery(filter: OpsDateFilter | null | undefined): string {
  if (!opsDateFilterActive(filter)) return '';
  return filter!.from === filter!.to ? '' : filter!.to;
}

/** Inclusive range on normalized `YYYY-MM-DD` keys (same as feed day headers). */
export function opsFeedDayInDateRange(dayYmd: string, filter: OpsDateFilter | null | undefined): boolean {
  if (!opsDateFilterActive(filter)) return true;
  const day = normalizeIsoDate(dayYmd);
  if (!day) return false;
  return day >= filter!.from && day <= filter!.to;
}

export function filterOpsFeedByDate(days: OpsFeedDay[], filter: OpsDateFilter | null | undefined): OpsFeedDay[] {
  if (!opsDateFilterActive(filter)) return days;
  return days.filter((day) => opsFeedDayInDateRange(day.date, filter));
}

/** Hong Kong calendar day for an ISO instant (for grouping/filter tests at HK midnight). */
export function hkYmdFromInstant(iso: string): string {
  const raw = String(iso || '').trim();
  if (!raw) return '';
  const parsed = Date.parse(raw);
  if (Number.isFinite(parsed)) return hkClock(new Date(parsed)).ymd;
  return normalizeIsoDate(raw);
}

/** Tags, search, and ship focus. A row must satisfy every active control. */
export function filterOpsFeed(
  days: OpsFeedDay[],
  input: {
    tags?: string[];
    query?: string;
    ship?: OpsShipFocus[];
    date?: OpsDateFilter | null;
    today: string;
  },
): OpsFeedDay[] {
  let current = filterOpsFeedByDate(days, input.date);
  current = filterOpsFeedByTags(current, input.tags || []);
  const query = String(input.query || '');
  if (query.trim()) {
    const next: OpsFeedDay[] = [];
    for (const day of current) {
      const rows = day.rows.filter((row) => matchesOpsOrderQuery(row.orderLabel, query));
      if (rows.length) next.push({ ...day, rows });
    }
    current = next;
  }
  const ship = input.ship || [];
  if (ship.length) {
    const want = new Set(ship);
    const next: OpsFeedDay[] = [];
    for (const day of current) {
      const rows = day.rows.filter((row) => {
        const window = opsShipWindow(row.shipDate, input.today);
        return window !== '' && want.has(window);
      });
      if (rows.length) next.push({ ...day, rows });
    }
    current = next;
  }
  return current;
}

function hexToRgba(hex: string, alpha: number): string {
  const raw = hex.replace('#', '').trim();
  const full = raw.length === 3 ? raw.split('').map((ch) => ch + ch).join('') : raw;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if (![r, g, b].every((n) => Number.isFinite(n))) return `rgba(55, 65, 81, ${alpha})`;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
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

/** End of a single clock time or an `earliest–latest` range. Empty stays empty. */
function feedSortTime(time: string): string {
  const idx = time.lastIndexOf('–');
  return (idx >= 0 ? time.slice(idx + 1) : time).trim();
}

function sortFeedRows(rows: OpsFeedRow[]): OpsFeedRow[] {
  return [...rows].sort((a, b) => {
    const ta = feedSortTime(a.time);
    const tb = feedSortTime(b.time);
    if (ta !== tb) {
      if (!ta) return 1;
      if (!tb) return -1;
      return ta < tb ? 1 : -1;
    }
    return a.key < b.key ? 1 : -1;
  });
}

export interface QuantityChangeView {
  /** 加單 when bottles went up. Decreases stay on the stored 改數量 type. */
  tag: '加單' | '改數量';
  text: string;
  emphasize: boolean;
  /** True only when the line has order-level （before→after） bottle totals. */
  hasOrderTotal: boolean;
}

interface QtyArrow {
  index: number;
  end: number;
  flavor: string;
  before: number;
  after: number;
  beforeText: string;
  afterText: string;
}

function tidyQtyRemainder(rest: string): string {
  return rest
    .replace(/\s+/g, ' ')
    .replace(/^[、,，;；\s]+/, '')
    .replace(/[、,，;；\s]+$/, '')
    .trim();
}

function findQtyArrows(headline: string): QtyArrow[] {
  const re = /(?:(冰糖|桂花|紅棗)\s*)?(\d+(?:\.\d+)?)\s*→\s*(\d+(?:\.\d+)?)/g;
  const hits: QtyArrow[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(headline))) {
    let end = match.index + match[0].length;
    if (headline.slice(end, end + 1) === '樽') end += 1;
    hits.push({
      index: match.index,
      end,
      flavor: match[1] || '',
      before: Number(match[2]),
      after: Number(match[3]),
      beforeText: match[2],
      afterText: match[3],
    });
  }
  return hits;
}

const QTY_FLAVORS = ['冰糖', '桂花', '紅棗'] as const;

/**
 * Order total from a headline that lists every flavor, including explicit 0→0.
 * A line that omits a flavor cannot be summed — those bottles were not stored.
 */
function completeFlavorTotals(
  arrows: QtyArrow[],
  expectedDelta?: number,
): { before: string; after: string } | null {
  const flavored = arrows.filter((hit) => hit.flavor);
  if (flavored.length !== QTY_FLAVORS.length) return null;
  const names = flavored.map((hit) => hit.flavor);
  if (!QTY_FLAVORS.every((name) => names.indexOf(name) >= 0)) return null;
  const before = flavored.reduce((sum, hit) => sum + hit.before, 0);
  const after = flavored.reduce((sum, hit) => sum + hit.after, 0);
  if (expectedDelta !== undefined && Math.abs(after - before - expectedDelta) > 1e-6) return null;
  return { before: formatBottleCount(before), after: formatBottleCount(after) };
}

function appendOrderTotal(line: string, totals: { before: string; after: string } | null): string {
  if (!totals || /（\d+(?:\.\d+)?→\d+(?:\.\d+)?）/.test(line)) return line;
  return `${line}（${totals.before}→${totals.after}）`;
}

/**
 * Turn a stored 改數量 headline into one colleague-facing line.
 * Order totals are used when the headline already has them, when an unscoped
 * N→M matches the stated 加單 / 減單 count, or when every flavor arrow is present
 * so the three counts can be summed. A partial line such as `桂花 50→70樽` does
 * not invent （50→70） as the order total.
 */
export function presentQuantityChange(headline: string): QuantityChangeView {
  const text = headline.trim();
  if (!text) return { tag: '改數量', text: '改數量', emphasize: true, hasOrderTotal: false };

  const canonical = /^(加單|減單) (\d+(?:\.\d+)?)樽（(\d+(?:\.\d+)?)→(\d+(?:\.\d+)?)）/.exec(text);
  if (canonical) {
    return {
      tag: canonical[1] === '加單' ? '加單' : '改數量',
      text,
      emphasize: true,
      hasOrderTotal: true,
    };
  }
  if (text.startsWith('改數量 ')) {
    return { tag: '改數量', text, emphasize: true, hasOrderTotal: false };
  }

  const stated = /(加單|減單)\s*(\d+(?:\.\d+)?)\s*樽/.exec(text);
  const arrows = findQtyArrows(text);
  if (stated && stated.index === 0) {
    const verb = stated[1] === '減單' ? '減單' : '加單';
    const amount = Number(stated[2]);
    const expectedDelta = verb === '加單' ? amount : -amount;
    const totalArrow = arrows.find(
      (hit) => !hit.flavor && Math.abs(hit.after - hit.before - expectedDelta) < 1e-6,
    );
    const head = `${verb} ${formatBottleCount(amount)}樽`;
    if (totalArrow) {
      const ranges = [
        { start: stated.index, end: stated.index + stated[0].length },
        { start: totalArrow.index, end: totalArrow.end },
      ].sort((a, b) => b.start - a.start);
      let rest = text;
      for (const range of ranges) rest = `${rest.slice(0, range.start)} ${rest.slice(range.end)}`;
      const note = tidyQtyRemainder(rest);
      const withTotal = `${head}（${totalArrow.beforeText}→${totalArrow.afterText}）`;
      const line = !note ? withTotal : note.startsWith('（') || note.startsWith('(') ? `${withTotal}${note}` : `${withTotal}、${note}`;
      return {
        tag: verb === '加單' ? '加單' : '改數量',
        text: line,
        emphasize: true,
        hasOrderTotal: true,
      };
    }
    const note = tidyQtyRemainder(text.slice(stated.index + stated[0].length));
    const base = note ? `${head}、${note}` : head;
    const totals = completeFlavorTotals(arrows, expectedDelta);
    return {
      tag: verb === '加單' ? '加單' : '改數量',
      text: appendOrderTotal(base, totals),
      emphasize: true,
      hasOrderTotal: Boolean(totals),
    };
  }

  if (arrows.length && arrows.every((hit) => hit.flavor)) {
    const delta = arrows.reduce((sum, hit) => sum + (hit.after - hit.before), 0);
    const bits = arrows.map((hit) => `${hit.flavor} ${hit.beforeText}→${hit.afterText}`).join('、');
    const totals = completeFlavorTotals(arrows, delta);
    if (delta > 0) {
      return {
        tag: '加單',
        text: appendOrderTotal(`加單 ${formatBottleCount(delta)}樽、${bits}`, totals),
        emphasize: true,
        hasOrderTotal: Boolean(totals),
      };
    }
    if (delta < 0) {
      return {
        tag: '改數量',
        text: appendOrderTotal(`減單 ${formatBottleCount(Math.abs(delta))}樽、${bits}`, totals),
        emphasize: true,
        hasOrderTotal: Boolean(totals),
      };
    }
    return {
      tag: '改數量',
      text: appendOrderTotal(`改數量 ${bits}`, totals),
      emphasize: true,
      hasOrderTotal: Boolean(totals),
    };
  }

  return { tag: '改數量', text, emphasize: true, hasOrderTotal: false };
}

const UNCHANGED_ADDRESS_CLAUSE = /(?:送貨日期維持|送貨日維持|日期維持|數量仍|維持不變)/;
const CONFIRMATION_DUMP = /即食燕窩回禮|confirmation/i;

interface GiftUpdateLine {
  tag: string;
  text: string;
  emphasize: boolean;
}

function dedupeText(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.replace(/\s+/g, ' ').trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(value.replace(/\s+/g, ' ').trim());
  }
  return out;
}

function isStreetAddress(value: string): boolean {
  const text = value.trim();
  if (text.length < 2 || text.length > 120) return false;
  if (/^(送貨|收件|電話|數量|包裝|味道|日期|總額)/.test(text)) return false;
  if (/即食燕窩|confirmation|special|總額|\$\d/i.test(text)) return false;
  return true;
}

/** Street values labeled 地址:. Skips 送貨地址 / 公司地址, which are section titles. */
function extractLabeledStreets(text: string): string[] {
  const re = /地址\s*[:：]/g;
  const found: string[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text))) {
    const prev = text.slice(Math.max(0, match.index - 2), match.index);
    if (prev.endsWith('送貨') || prev.endsWith('公司')) continue;
    let rest = text.slice(match.index + match[0].length);
    const stop = rest.search(
      /【|📩|即食燕窩|Confirmation|送貨日|送貨日期|收件人|電話|數量|包裝|味道|Special|總額|扣減|Big\s*Day/i,
    );
    if (stop >= 0) rest = rest.slice(0, stop);
    const street = rest.replace(/\s+/g, ' ').trim().replace(/[，,、；;]+$/g, '');
    if (isStreetAddress(street)) found.push(street);
  }
  return dedupeText(found);
}

function extractStatedAddressChanges(text: string): string[] {
  const found: string[] = [];
  const patterns = [
    /收件人(?:姓名)?改為\s*[^；;【]+/g,
    /電話[^；;【]{0,24}→[^；;【]+/g,
    /送貨日(?:期)?[^；;【]{0,40}→[^；;【]+/g,
  ];
  for (const pattern of patterns) {
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      const clause = match[0].replace(/\s+/g, ' ').trim();
      if (clause) found.push(clause);
    }
  }
  return dedupeText(found);
}

function dropUnchangedClauses(text: string): string {
  const parts = text.split(/[；;]/).map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return '';
  const kept = parts.filter((part) => !UNCHANGED_ADDRESS_CLAUSE.test(part));
  if (!kept.length) return '';
  if (kept.length === parts.length && parts.length < 2) return text.trim();
  return kept.join('；');
}

function isConfirmationDump(text: string): boolean {
  if (CONFIRMATION_DUMP.test(text)) return true;
  return (
    /地址\s*[:：]/.test(text) &&
    /(?:送貨日|收件人|電話)/.test(text) &&
    /(?:味道\s*[:：]|總額|Special|數量\s*[:：]|Big\s*Day)/i.test(text)
  );
}

/**
 * Keep the street address and any clause that states an address-field change.
 * A pasted 即食燕窩 confirmation repeats delivery date, recipient, phone, flavors,
 * and price; those are not the change.
 */
export function trimAddressDetail(text: string): string {
  const raw = text.replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  if (!isConfirmationDump(raw)) return dropUnchangedClauses(raw);
  const parts = dedupeText([...extractLabeledStreets(raw), ...extractStatedAddressChanges(raw)]);
  return parts.join('；');
}

export interface AddressUpdateView {
  /** 改地址 when a previous street changed. 地址更新 when the street is filled in for the first time. */
  tag: '改地址' | '地址更新';
  text: string;
}

function addressSides(body: string): { before: string; after: string } | null {
  const arrow = body.indexOf(' → ');
  if (arrow < 0) return null;
  return { before: body.slice(0, arrow).trim(), after: body.slice(arrow + ' → '.length).trim() };
}

/**
 * 改地址 needs an old street. 地址更新 is only the new street.
 * A historical `地址改為：…` headline has no old street, so it stays 改地址 and does not invent one.
 */
export function classifyAddressUpdate(headline: string): AddressUpdateView {
  const raw = headline.trim();
  const cleared = /^地址已清除（原：(.+)）$/.exec(raw);
  if (cleared) {
    const before = trimAddressDetail(cleared[1]);
    return { tag: '改地址', text: before ? `改地址 ${before} → 已清除` : '改地址 已清除' };
  }
  const firstFill = /^地址更新[:：]\s*(.*)$/.exec(raw);
  if (firstFill) {
    const after = trimAddressDetail(firstFill[1]);
    return { tag: '地址更新', text: after ? `地址更新 ${after}` : '地址更新' };
  }
  const changed = /^改地址[:：]\s*(.*)$/.exec(raw);
  const sides = changed ? addressSides(changed[1]) : null;
  if (sides) {
    const before = trimAddressDetail(sides.before);
    const after = sides.after === '已清除' ? '已清除' : trimAddressDetail(sides.after);
    if (before && after && before !== after) return { tag: '改地址', text: `改地址 ${before} → ${after}` };
    if (after && after !== '已清除') return { tag: '地址更新', text: `地址更新 ${after}` };
    if (before && after === '已清除') return { tag: '改地址', text: `改地址 ${before} → 已清除` };
  }
  const legacy = parseGiftChange('改地址', raw);
  if (legacy.after === '已清除') {
    const before = trimAddressDetail(legacy.before);
    return { tag: '改地址', text: before ? `改地址 ${before} → 已清除` : '改地址 已清除' };
  }
  const after = trimAddressDetail(legacy.after || '');
  const before = trimAddressDetail(legacy.before);
  if (before && after && before !== after) return { tag: '改地址', text: `改地址 ${before} → ${after}` };
  if (after) return { tag: '改地址', text: `改地址 ${after}` };
  return { tag: '改地址', text: '改地址' };
}

/** Display line for a stored address headline. Full confirmation blobs stay in the database. */
export function presentAddressUpdate(headline: string): string {
  return classifyAddressUpdate(headline).text;
}

/** A payment recorded into the accounts. "Not yet paid" notes stay 要改單. */
function isRecordedPayment(part: string): boolean {
  const text = part.trim();
  if (!text) return false;
  if (/未比|未付|尚未|未入帳|仍未付/.test(text)) return false;
  if (/Full\s*Paid|已記|付款圖|入帳|已付/.test(text)) return true;
  if (/加單尾數|尾數／|第二次付款/.test(text)) return true;
  if (/只係尾數|已於.{0,40}報過/.test(text)) return true;
  return false;
}

function splitPaymentAndChange(text: string): GiftUpdateLine[] {
  const parts = text.split(/[；;]/).map((part) => part.trim()).filter(Boolean);
  const buckets: { tag: '入帳' | '要改單'; parts: string[] }[] = [];
  for (const part of parts) {
    if (UNCHANGED_ADDRESS_CLAUSE.test(part)) continue;
    const tag = isRecordedPayment(part) ? '入帳' : '要改單';
    const last = buckets[buckets.length - 1];
    if (last && last.tag === tag) last.parts.push(part);
    else buckets.push({ tag, parts: [part] });
  }
  return buckets.map((bucket) => ({ tag: bucket.tag, text: bucket.parts.join('；'), emphasize: false }));
}

interface FlavorSplit {
  confirmation: string;
  rest: string;
  confirmationLeads: boolean;
}

/** Pull a real 味道確認 phrase out of a headline. `味道:` alone is a breakdown, not a confirmation. */
function splitFlavorConfirmation(text: string): FlavorSplit {
  const raw = text.trim();
  const paren = /（(味道確認[^）]*)）/.exec(raw);
  if (paren) {
    const rest = raw.replace(paren[0], '').replace(/^[、；;\s]+|[、；;\s]+$/g, '').trim();
    return { confirmation: paren[1].trim(), rest, confirmationLeads: false };
  }
  const lead = /^(味道確認[^；;]*)/.exec(raw);
  if (lead) {
    const rest = raw.slice(lead[0].length).replace(/^[；;\s]+/, '').trim();
    return { confirmation: lead[1].trim(), rest, confirmationLeads: true };
  }
  const mid = /(味道確認[^；;）)]*)/.exec(raw);
  if (mid) {
    const rest = raw
      .replace(mid[0], '')
      .replace(/[；;]{2,}/g, '；')
      .replace(/^[；;\s]+|[；;\s]+$/g, '')
      .trim();
    return { confirmation: mid[1].trim(), rest, confirmationLeads: false };
  }
  return { confirmation: '', rest: raw, confirmationLeads: false };
}

function presentFlavorAware(tag: string, text: string, emphasize: boolean): GiftUpdateLine[] {
  const split = splitFlavorConfirmation(text);
  const rest = dropUnchangedClauses(split.rest);
  const lines: GiftUpdateLine[] = [];
  const main = rest || (split.confirmation ? '' : text.trim());
  const mainLine = main ? { tag, text: main, emphasize } : null;
  const confirmLine = split.confirmation
    ? { tag: '味道確認', text: split.confirmation, emphasize: false }
    : null;
  if (split.confirmationLeads) {
    if (confirmLine) lines.push(confirmLine);
    if (mainLine) lines.push(mainLine);
  } else {
    if (mainLine) lines.push(mainLine);
    if (confirmLine) lines.push(confirmLine);
  }
  if (!lines.length) lines.push({ tag, text: text.trim() || tag, emphasize });
  return lines;
}

function presentChangeRequest(headline: string): GiftUpdateLine[] {
  const split = splitFlavorConfirmation(headline.trim() || '要改單');
  const lines: GiftUpdateLine[] = [];
  const confirm = split.confirmation
    ? { tag: '味道確認', text: split.confirmation, emphasize: false }
    : null;
  const rest = splitPaymentAndChange(dropUnchangedClauses(split.rest));
  if (split.confirmationLeads && confirm) lines.push(confirm);
  lines.push(...rest);
  if (!split.confirmationLeads && confirm) lines.push(confirm);
  if (!lines.length) lines.push({ tag: '要改單', text: headline.trim() || '要改單', emphasize: false });
  return lines;
}

function presentStoredGiftUpdate(tag: string, headline: string): GiftUpdateLine[] {
  if (tag === '改數量') {
    const view = presentQuantityChange(headline);
    return presentFlavorAware(view.tag, view.text, view.emphasize);
  }
  if (tag === '改地址' || tag === '地址更新') {
    const view = classifyAddressUpdate(headline);
    const addressTag = tag === '地址更新' ? '地址更新' : view.tag;
    const text =
      addressTag === '地址更新' && view.tag !== '地址更新'
        ? `地址更新 ${view.text.replace(/^改地址\s*/, '')}`
        : view.text;
    return presentFlavorAware(addressTag, text, false);
  }
  if (tag === '新訂單') return [{ tag: '新訂單', text: headline.trim() || '新回禮訂單', emphasize: false }];
  if (tag === '要改單') return presentChangeRequest(headline);
  const label = tag.trim() || '更新';
  return presentFlavorAware(label, headline.trim() || label, false);
}

interface FeedDraft {
  key: string;
  date: string;
  time: string;
  category: OpsFeedRow['category'];
  tag: string;
  text: string;
  emphasize: boolean;
  orderLabel: string;
  sourceUrl: string;
  sample: boolean;
  shipDate: string;
  group: string;
}

function orderIdentity(source: 'gift' | 'woo', orderNumber: string, orderId: number | null, name: string): string {
  const number = String(orderNumber || '').replace(/^#/, '').trim().toLowerCase();
  if (number) return `${source}:${number}`;
  if (orderId) return `${source}:id:${orderId}`;
  const person = String(name || '').trim().toLowerCase();
  return person ? `${source}:name:${person}` : `${source}:unknown`;
}

/** One clock, or earliest–latest. Same HH:MM collapses to that time. */
export function formatFeedTimeRange(times: string[]): string {
  const unique = Array.from(new Set(times.map((time) => time.trim()).filter(Boolean))).sort();
  if (unique.length === 0) return '';
  if (unique.length === 1) return unique[0];
  return `${unique[0]}–${unique[unique.length - 1]}`;
}

function compareDrafts(a: FeedDraft, b: FeedDraft): number {
  const rank = (draft: FeedDraft) => {
    if (draft.tag === '新訂單' && !draft.time) return '0';
    if (draft.time) return `1${draft.time}`;
    return `2${draft.tag}`;
  };
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra < rb ? -1 : 1;
  return a.key < b.key ? -1 : 1;
}

function groupFeedDrafts(drafts: FeedDraft[]): OpsFeedRow[] {
  const byGroup = new Map<string, FeedDraft[]>();
  for (const draft of drafts) {
    const list = byGroup.get(draft.group) || [];
    list.push(draft);
    byGroup.set(draft.group, list);
  }
  const rows: OpsFeedRow[] = [];
  for (const [group, items] of Array.from(byGroup.entries())) {
    const ordered = [...items].sort(compareDrafts);
    const lines: OpsFeedLine[] = [];
    const seen = new Set<string>();
    for (const item of ordered) {
      const sig = `${item.tag}\n${item.text}`;
      if (seen.has(sig)) continue;
      seen.add(sig);
      lines.push({ key: item.key, time: item.time, tag: item.tag, text: item.text, emphasize: item.emphasize });
    }
    const tags: string[] = [];
    for (const line of lines) {
      if (!tags.includes(line.tag)) tags.push(line.tag);
    }
    const byLatest = [...items].sort((a, b) => {
      if (a.time !== b.time) {
        if (!a.time) return 1;
        if (!b.time) return -1;
        return a.time < b.time ? 1 : -1;
      }
      return a.key < b.key ? 1 : -1;
    });
    rows.push({
      key: group,
      date: items[0].date,
      time: formatFeedTimeRange(items.map((item) => item.time)),
      category: items[0].category,
      tags,
      lines,
      orderLabel: byLatest[0]?.orderLabel || items[0].orderLabel,
      sourceUrl: byLatest.find((item) => item.sourceUrl)?.sourceUrl || '',
      sample: items.some((item) => item.sample),
      shipDate: items.map((item) => item.shipDate).find((date) => date) || '',
    });
  }
  return rows;
}

const RULE_SAMPLE_KEY = 'sample-rule';

/**
 * Internal update feed. One row per order per Hong Kong day — same-day writes
 * for that order stack inside the row. Days are not collapsed across orders.
 * The 規則 chip shows one labeled sample because announcements are not stored.
 */
export function buildOpsFeed(input: {
  giftRows: OpsBoardRow[];
  reschedules: OpsFeedReschedule[];
  today: string;
  chip: OpsFeedChip;
}): OpsFeedDay[] {
  const drafts: FeedDraft[] = [];
  if (input.chip === 'all' || input.chip === 'gift') {
    for (const row of input.giftRows) {
      if (row.source !== 'gift' || !row.date) continue;
      const views = presentStoredGiftUpdate(row.tag, row.headline);
      views.forEach((view, index) => {
        drafts.push({
          key: views.length > 1 ? `${row.key}:${index}:${view.tag}` : row.key,
          date: row.date,
          time: row.eventTime || '',
          category: 'WEDDING',
          tag: view.tag,
          text: view.text,
          emphasize: view.emphasize,
          orderLabel: orderPersonLabel(row.orderNumber, row.name),
          sourceUrl: row.sourceUrl,
          sample: false,
          shipDate: normalizeIsoDate(row.shipDate) || '',
          group: `${row.date}|${orderIdentity('gift', row.orderNumber, row.orderId, row.name)}`,
        });
      });
    }
  }
  if (input.chip === 'all' || input.chip === 'woo') {
    for (const row of input.reschedules) {
      const created = String(row.createdAt || '');
      const date = normalizeIsoDate(created) || normalizeIsoDate(row.toDate);
      if (!date) continue;
      const before = row.fromDate ? formatSlashDate(row.fromDate) : '';
      const after = row.toDate ? formatSlashDate(row.toDate) : '';
      drafts.push({
        key: `reschedule-${row.id}`,
        date,
        time: eventClockTime(created),
        category: 'WOO改期',
        tag: '改期',
        text: before || after ? `改期 ${before || '—'} → ${after || '—'}` : '改期',
        emphasize: false,
        orderLabel: orderPersonLabel(row.orderNumber, row.customerName),
        sourceUrl: '',
        sample: false,
        shipDate: normalizeIsoDate(row.toDate) || '',
        group: `${date}|${orderIdentity('woo', row.orderNumber, null, row.customerName)}`,
      });
    }
  }
  if (input.chip === 'rule') {
    drafts.push({
      key: RULE_SAMPLE_KEY,
      date: input.today,
      time: '',
      category: '規則',
      tag: '規則',
      text: '示例：規則公告尚未儲存，這行只供看版面',
      emphasize: false,
      orderLabel: '—',
      sourceUrl: '',
      sample: true,
      shipDate: '',
      group: `${input.today}|rule`,
    });
  }

  const rows = groupFeedDrafts(drafts);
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
  /** Target ship dates for orders referenced by stored events, including ones outside the recent window. */
  orderShipDates?: Record<number, string>;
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

  const shipById = new Map<number, string>();
  for (const order of input.wooOrders) {
    const day = normalizeIsoDate(order.targetShipDate);
    if (day) shipById.set(order.id, day);
  }
  for (const order of input.giftRecent) {
    const day = normalizeIsoDate(order.targetShipDate);
    if (day) shipById.set(order.id, day);
  }
  for (const [rawId, rawDate] of Object.entries(input.orderShipDates || {})) {
    const day = normalizeIsoDate(rawDate);
    const id = Number(rawId);
    if (day && Number.isInteger(id)) shipById.set(id, day);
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
      shipDate: event.orderId ? shipById.get(event.orderId) || '' : '',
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
      shipDate: shipById.get(order.id) || '',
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
