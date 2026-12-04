import db from './db';

/**
 * One-shot feed rows for the Cindy wedding-gift sync, 2026-11-20 through 2026-12-04.
 * Additive only: existing ops_update_events rows are never updated or deleted.
 * The app_migrations key is written after every 新訂單 row is linked to a ClickUp order,
 * same idea as the payment-ledger one-shots that wait until the stored rows are ready.
 */
export const CINDY_GIFT_BACKFILL_MIGRATION = 'ops_gift_cindy_backfill_20261120_20261204_v1';

export const CINDY_GIFT_BACKFILL_INSERT_SQL = `INSERT INTO ops_update_events (
       user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key, created_at
     ) VALUES (?, ?, 'gift', ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (user_id, dedupe_key) DO NOTHING`;

export interface CindyGiftBackfillRow {
  dedupeKey: string;
  /** Hong Kong day the team was told. The feed groups on this, not on created_at. */
  eventDate: string;
  /**
   * Stored in created_at. A date with no clock leaves the time column blank.
   * A clock is set only when the source stated one.
   */
  createdAt: string;
  tag: '新訂單' | '改數量' | '改地址' | '要改單';
  orderNumber: string;
  customerName: string;
  headline: string;
  sourceUrl: string;
  taskId: string;
}

interface RowInput {
  eventDate: string;
  tag: CindyGiftBackfillRow['tag'];
  orderNumber: string;
  customerName: string;
  headline: string;
  taskId: string;
  createdAt?: string;
  dedupeKey?: string;
}

function row(input: RowInput): CindyGiftBackfillRow {
  return {
    dedupeKey: input.dedupeKey ?? `cindy-backfill:${input.eventDate}:${input.orderNumber}:${input.tag}`,
    eventDate: input.eventDate,
    createdAt: input.createdAt ?? input.eventDate,
    tag: input.tag,
    orderNumber: input.orderNumber,
    customerName: input.customerName,
    headline: input.headline,
    sourceUrl: `https://app.clickup.com/t/${input.taskId}`,
    taskId: input.taskId,
  };
}

/** 29 rows: 6 new orders, 22 Cindy section-一 changes, plus the 4 Dec afternoon Ivy scan. */
export const CINDY_GIFT_BACKFILL_ROWS: readonly CindyGiftBackfillRow[] = [
  row({
    eventDate: '2026-11-20',
    tag: '改數量',
    orderNumber: '12104',
    customerName: 'Shirley Ho & Billy Yu',
    headline:
      '加單 10樽 45ml 冰糖 160→170樽（45ml 桂花40／冰糖40／紅棗40，25ml 冰糖25／桂花25）',
    taskId: 'z94x8e8u0a',
  }),
  row({
    eventDate: '2026-11-23',
    tag: '要改單',
    orderNumber: '12130',
    customerName: 'Joy & Chi',
    headline:
      '送貨日 12-05→12-06；送貨時間改為 09:30–12:00；收件人劉先生；客人送貨日期對齊＝客人送貨日期欄 2026-12-06（原 Woo note 寫 2026年12月5日）',
    taskId: 'z94x8e9270',
  }),
  row({
    eventDate: '2026-11-23',
    tag: '改地址',
    orderNumber: '10991',
    customerName: 'Hiuyan & Hongcheng',
    headline:
      '地址改為：ClubONE 維港皇宴（ClubONE The Victoria），九龍尖沙咀東麼地道68號帝國中心1樓；收件人改為 Joyce（場地負責人）；送貨日期維持 2026-12-05',
    taskId: '86eyn7w1r',
  }),
  row({
    eventDate: '2026-11-24',
    tag: '新訂單',
    orderNumber: '12390',
    customerName: 'Rita Leung & William Chung',
    headline: '新回禮訂單 45ml×150',
    taskId: 'z94x8eekz0',
  }),
  row({
    eventDate: '2026-11-24',
    tag: '新訂單',
    orderNumber: '12391',
    customerName: 'Ivy Lai & Klaus Leung',
    headline: '新回禮訂單 45ml×250',
    taskId: 'z94x8eektw',
  }),
  row({
    eventDate: '2026-11-24',
    tag: '改地址',
    orderNumber: '12272',
    customerName: 'Ms Wong',
    headline:
      '地址改為：新界西沙海映路 9 號 Goofy Waves Go Park Aqua；送貨日對齊客人送貨日期欄 2026-12-05（原 Woo note 2026年12月4日）；收件人 Natalie Wong & Alvin Yeung',
    taskId: 'z94x8ecqb3',
  }),
  row({
    eventDate: '2026-11-25',
    tag: '改地址',
    orderNumber: '10989',
    customerName: 'Jessica Chan & Jan Valenta',
    headline: '地址改為：九龍灣合力工業中心B座6樓611至613；收件聯絡 Carman Li',
    createdAt: '2026-11-24 12:11:00',
    taskId: '86eyp7m63',
  }),
  row({
    eventDate: '2026-11-25',
    tag: '改地址',
    orderNumber: '12046',
    customerName: 'Joan／陳小姐／黃太',
    headline:
      '地址改為：囍雲軒（HEYA）— 九龍尖沙咀彌敦道 100 號 The ONE 5 樓 L503-L504 號舖；96樽地址已補；50樽公司地址仍未寫入網店送貨欄',
    taskId: 'z94x8e7yqf',
  }),
  row({
    eventDate: '2026-11-25',
    tag: '要改單',
    orderNumber: '9831',
    customerName: 'Mary Lam & Sam Lee',
    headline: '加單尾數 $2,440；加單 80樽（120→200）已於 11-13 報過，今次只係尾數',
    taskId: '86ey3y6bt',
  }),
  row({
    eventDate: '2026-11-25',
    tag: '新訂單',
    orderNumber: '12393',
    customerName: 'Floris Wong & Kieran Tsang',
    headline: '新回禮訂單 25ml×120',
    taskId: 'z94x8eevaq',
  }),
  row({
    eventDate: '2026-11-26',
    tag: '新訂單',
    orderNumber: '12397',
    customerName: 'Zita Mak & Nunca Lee',
    headline: '新回禮訂單 45ml×100',
    taskId: 'z94x8eexd7',
  }),
  row({
    eventDate: '2026-11-26',
    tag: '要改單',
    orderNumber: '12390',
    customerName: 'Rita Leung & William Chung',
    headline: '已記 Full Paid $6,220.50',
    taskId: 'z94x8eekz0',
  }),
  row({
    eventDate: '2026-11-26',
    tag: '要改單',
    orderNumber: '12393',
    customerName: 'Floris Wong & Kieran Tsang',
    headline: '已記 Full Paid $3,503',
    taskId: 'z94x8eevaq',
  }),
  row({
    eventDate: '2026-11-27',
    tag: '要改單',
    orderNumber: '12314',
    customerName: 'Anita & Chapman',
    headline: '送貨時間 2-5pm→12-5pm',
    createdAt: '2026-11-26 16:23:00',
    taskId: 'z94x8edf0v',
  }),
  row({
    eventDate: '2026-11-30',
    tag: '改數量',
    orderNumber: '12091',
    customerName: 'Kirsty Fu & Fai Chan',
    headline: '加單100樽 240→340樽',
    taskId: 'z94x8e8kef',
  }),
  row({
    eventDate: '2026-11-30',
    tag: '要改單',
    orderNumber: '9178',
    customerName: 'Edwin Lee (Ar Hei)',
    headline: '尾數／第二次付款 $1,865；數量仍 96樽',
    taskId: '86excunxa',
  }),
  row({
    eventDate: '2026-11-30',
    tag: '改數量',
    orderNumber: '9828',
    customerName: 'Yannie Tsang',
    headline: '加單10樽 70→80樽',
    taskId: '86exxg464',
  }),
  row({
    eventDate: '2026-12-01',
    tag: '改數量',
    orderNumber: '9827',
    customerName: 'Crystal Tse & Pakco Leung',
    headline: '減單12樽 192→180樽',
    taskId: '86exhvuwj',
  }),
  row({
    eventDate: '2026-12-02',
    tag: '新訂單',
    orderNumber: '12443',
    customerName: 'Anna Kwok & Mark Lai',
    headline: '新回禮訂單 45ml×168',
    createdAt: '2026-12-01 21:51:00',
    taskId: 'z94x8efwb9',
  }),
  row({
    eventDate: '2026-12-02',
    tag: '要改單',
    orderNumber: '12393',
    customerName: 'Floris Wong & Kieran Tsang',
    headline: '當中有24樽由 25ml upgrade 至 45ml（合共仍 120樽）',
    taskId: 'z94x8eevaq',
  }),
  row({
    eventDate: '2026-12-02',
    tag: '要改單',
    orderNumber: '10282',
    customerName: '呂小姐（Janice & Tung）',
    headline: '未比尾數；會場只支付半數',
    taskId: '86ex29raf',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '新訂單',
    orderNumber: '12449',
    customerName: 'Sarah Chan and Kenneth Lau',
    headline: '新回禮訂單 25ml×120',
    taskId: 'z94x8edmrq',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '改數量',
    orderNumber: '12274',
    customerName: 'Ms Leung',
    headline: '加單 35樽 65→100樽（味道確認桂花）',
    taskId: 'z94x8ecq8m',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '要改單',
    orderNumber: '12266',
    customerName: 'Wilson',
    headline:
      '味道確認桂花×78／紅棗×78；已記尾數／Full Paid；加收件人 Bella Cheung；確認送貨日 1/1/2027（舊 note 12-31，未自動對齊）',
    taskId: 'z94x8ecp62',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '要改單',
    orderNumber: '12265',
    customerName: '李小姐',
    headline: '味道確認桂花×70／紅棗×30；數量仍 100',
    taskId: 'z94x8ecpcv',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '要改單',
    orderNumber: '10268',
    customerName: 'Pinky Lau & Vincent Lin',
    headline: '加收件人連創謙；送貨時間 12-5pm→3:30-5pm；送貨日仍 12-11',
    taskId: '86eyambqy',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '改數量',
    orderNumber: '12272',
    customerName: 'Ms Wong',
    headline: '加單 10樽 190→200樽、冰糖 90→95、桂花 100→105',
    taskId: 'z94x8ecqb3',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '要改單',
    orderNumber: '12391',
    customerName: 'Ivy Lai & Klaus Leung',
    headline: '付款圖「R7606289」；ClickUp Payment 欄仍空白',
    taskId: 'z94x8eektw',
  }),
  row({
    eventDate: '2026-12-04',
    tag: '要改單',
    orderNumber: '12391',
    customerName: 'Ivy Lai & Klaus Leung',
    headline: 'confirm 加20盒星空桂花',
    createdAt: '2026-12-04 12:09:00',
    dedupeKey: 'cindy-backfill:2026-12-04:12391:要改單:afternoon-scan',
    taskId: 'z94x8eektw',
  }),
];

export interface CindyClickUpOrder {
  id: number;
  userId: number;
  poNumber: string | null;
  taskId: string | null;
  name: string | null;
}

export interface CindyGiftBackfillInsert {
  userId: number;
  orderId: number | null;
  row: CindyGiftBackfillRow;
}

export interface CindyGiftBackfillPlan {
  inserts: CindyGiftBackfillInsert[];
  /**
   * True when the account that holds the most of these orders also has a ClickUp
   * row for every 新訂單. Until then the migration key stays unset so a later sync
   * can still link those new orders and suppress the 14-day synthetic line.
   */
  complete: boolean;
}

function normalizeOrderNumber(value: string | null | undefined): string {
  return String(value || '').trim().replace(/^#/, '').trim();
}

/** Task id outranks an order-number match. 0 means no match. */
function matchRank(order: CindyClickUpOrder, item: CindyGiftBackfillRow): number {
  const taskId = item.taskId.trim();
  const storedTask = String(order.taskId || '').trim();
  const po = normalizeOrderNumber(order.poNumber);
  if (taskId && (storedTask === taskId || po === taskId)) return 2;
  if (po === item.orderNumber) return 1;
  const name = String(order.name || '').trim();
  if (/^\d+$/.test(item.orderNumber)) {
    const prefixed = new RegExp(`^#?${item.orderNumber}(?:\\s*[-–—:]|\\s|$)`);
    if (prefixed.test(name)) return 1;
  }
  return 0;
}

/**
 * Decide which rows to insert. A user receives a row when one of their ClickUp
 * orders matches it. The user with the most matches also receives change rows
 * whose order is not in the database yet. New-order rows are omitted until a
 * ClickUp order exists, so the 14-day synthetic 新訂單 is not doubled.
 */
export function planCindyGiftBackfill(
  rows: readonly CindyGiftBackfillRow[],
  orders: readonly CindyClickUpOrder[],
): CindyGiftBackfillPlan {
  const matchesByUser = new Map<number, Map<string, { orderId: number; rank: number }>>();
  const sorted = [...orders].sort((a, b) => a.id - b.id || a.userId - b.userId);
  for (const order of sorted) {
    if (!Number.isFinite(order.userId) || order.userId <= 0) continue;
    for (const item of rows) {
      const rank = matchRank(order, item);
      if (!rank) continue;
      let byKey = matchesByUser.get(order.userId);
      if (!byKey) {
        byKey = new Map();
        matchesByUser.set(order.userId, byKey);
      }
      const prev = byKey.get(item.dedupeKey);
      if (!prev || rank > prev.rank) byKey.set(item.dedupeKey, { orderId: order.id, rank });
    }
  }

  const userIds = Array.from(matchesByUser.keys()).sort((a, b) => a - b);
  let primary: number | null = null;
  let primaryCount = -1;
  for (const userId of userIds) {
    const count = matchesByUser.get(userId)?.size ?? 0;
    if (count > primaryCount) {
      primary = userId;
      primaryCount = count;
    }
  }

  const inserts: CindyGiftBackfillInsert[] = [];
  for (const userId of userIds) {
    const byKey = matchesByUser.get(userId)!;
    for (const item of rows) {
      const hit = byKey.get(item.dedupeKey);
      if (hit) {
        inserts.push({ userId, orderId: hit.orderId, row: item });
        continue;
      }
      if (userId !== primary) continue;
      if (item.tag === '新訂單') continue;
      inserts.push({ userId, orderId: null, row: item });
    }
  }

  const linkedNew = new Set(
    inserts
      .filter((item) => item.userId === primary && item.row.tag === '新訂單' && item.orderId != null)
      .map((item) => item.row.dedupeKey),
  );
  const newRows = rows.filter((item) => item.tag === '新訂單');
  const complete = primary != null && newRows.every((item) => linkedNew.has(item.dedupeKey));
  return { inserts, complete };
}

interface OrderQueryRow {
  id: number | string;
  user_id: number | string;
  po_number: string | null;
  original_order_id: string | null;
  name: string | null;
}

/**
 * Insert the Cindy rows once per database.
 * Pass userId only from tests, so a shared database does not also write other accounts.
 * Production omits it and includes every ClickUp account that holds one of these orders.
 */
export async function backfillCindyGiftUpdatesOnce(opts?: {
  userId?: number;
}): Promise<{ inserted: number; applied: boolean }> {
  const done = await db
    .prepare(`SELECT key FROM app_migrations WHERE key = ?`)
    .get(CINDY_GIFT_BACKFILL_MIGRATION);
  if (done) return { inserted: 0, applied: false };

  const orderRows = (await db
    .prepare(
      `SELECT id, user_id, po_number, original_order_id, name
       FROM orders
       WHERE source_platform = 'clickup'`,
    )
    .all()) as OrderQueryRow[];
  const orders: CindyClickUpOrder[] = orderRows
    .map((order) => ({
      id: Number(order.id),
      userId: Number(order.user_id),
      poNumber: order.po_number,
      taskId: order.original_order_id,
      name: order.name,
    }))
    .filter((order) => (opts?.userId ? order.userId === opts.userId : true));

  const plan = planCindyGiftBackfill(CINDY_GIFT_BACKFILL_ROWS, orders);
  if (!plan.inserts.length) return { inserted: 0, applied: false };

  let inserted = 0;
  await db.transaction(async () => {
    const insert = db.prepare(CINDY_GIFT_BACKFILL_INSERT_SQL);
    for (const item of plan.inserts) {
      const result = await insert.run(
        item.userId,
        item.orderId,
        item.row.tag,
        item.row.orderNumber,
        item.row.customerName,
        item.row.eventDate,
        item.row.headline,
        item.row.sourceUrl,
        item.row.dedupeKey,
        item.row.createdAt,
      );
      inserted += result.changes;
    }
    if (plan.complete) {
      await db
        .prepare(`INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING`)
        .run(CINDY_GIFT_BACKFILL_MIGRATION);
    }
  });
  return { inserted, applied: plan.complete };
}
