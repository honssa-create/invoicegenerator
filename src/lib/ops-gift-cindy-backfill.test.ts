import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  buildOpsPageModel,
  eventClockTime,
  parseGiftChange,
  visibleUpdateTags,
  type OpsSourceOrder,
  type OpsStoredEvent,
} from './ops-updates';
import {
  CINDY_GIFT_BACKFILL_INSERT_SQL,
  CINDY_GIFT_BACKFILL_MIGRATION,
  CINDY_GIFT_BACKFILL_ROWS,
  planCindyGiftBackfill,
  type CindyClickUpOrder,
  type CindyGiftBackfillRow,
} from './ops-gift-cindy-backfill';

const NEW_ORDER_NUMBERS = ['12390', '12391', '12393', '12397', '12443', '12449'];

function order(partial: Partial<CindyClickUpOrder> & Pick<CindyClickUpOrder, 'id' | 'userId'>): CindyClickUpOrder {
  return {
    poNumber: null,
    taskId: null,
    name: null,
    ...partial,
  };
}

describe('Cindy wedding-gift backfill list', () => {
  it('lists the 29 rows from 20 Nov through 4 Dec, with unique dedupe keys', () => {
    expect(CINDY_GIFT_BACKFILL_ROWS).toHaveLength(29);
    expect(new Set(CINDY_GIFT_BACKFILL_ROWS.map((row) => row.dedupeKey)).size).toBe(29);
    expect(CINDY_GIFT_BACKFILL_ROWS.every((row) => row.dedupeKey.startsWith('cindy-backfill:'))).toBe(true);
    expect(CINDY_GIFT_BACKFILL_INSERT_SQL).toContain("source");
    expect(CINDY_GIFT_BACKFILL_INSERT_SQL).toContain("ON CONFLICT (user_id, dedupe_key) DO NOTHING");
    expect(CINDY_GIFT_BACKFILL_INSERT_SQL).toContain("'gift'");
    expect(CINDY_GIFT_BACKFILL_INSERT_SQL).not.toMatch(/\bUPDATE\b|\bDELETE\b/i);

    const dates = CINDY_GIFT_BACKFILL_ROWS.map((row) => row.eventDate);
    expect(dates.every((date) => date >= '2026-11-20' && date <= '2026-12-04')).toBe(true);
    expect(CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '新訂單').map((row) => row.orderNumber)).toEqual(
      NEW_ORDER_NUMBERS,
    );
    expect(CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '改數量')).toHaveLength(6);
    expect(CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '改地址')).toHaveLength(4);
    expect(CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '要改單')).toHaveLength(13);

    expect(CINDY_GIFT_BACKFILL_ROWS.map((row) => visibleUpdateTags(row.tag, row.headline))).toEqual([
      ['數量更新'],
      ['送貨時間', '收件人'],
      ['地址更新', '收件人'],
      ['新訂單'],
      ['新訂單'],
      ['地址更新', '送貨時間', '收件人'],
      ['地址更新', '收件人'],
      ['地址更新'],
      ['付款'],
      ['新訂單'],
      ['新訂單'],
      ['付款'],
      ['付款'],
      ['送貨時間'],
      ['數量更新'],
      ['付款'],
      ['數量更新'],
      ['數量更新'],
      ['新訂單'],
      ['容量更新'],
      ['付款'],
      ['新訂單'],
      ['數量更新', '口味更新'],
      ['口味更新', '付款', '送貨時間', '收件人'],
      ['口味更新'],
      ['送貨時間', '收件人'],
      ['數量更新'],
      ['付款'],
      ['數量更新', '口味更新'],
    ]);
    expect(CINDY_GIFT_BACKFILL_ROWS.every((row) => visibleUpdateTags(row.tag, row.headline).length > 0)).toBe(true);
    expect(
      CINDY_GIFT_BACKFILL_ROWS.some((row) => visibleUpdateTags(row.tag, row.headline).includes('要改單')),
    ).toBe(false);

    const afternoon = CINDY_GIFT_BACKFILL_ROWS.find((row) => row.dedupeKey.endsWith(':afternoon-scan'));
    expect(afternoon).toMatchObject({
      eventDate: '2026-12-04',
      orderNumber: '12391',
      tag: '要改單',
      headline: 'confirm 加20盒星空桂花',
      createdAt: '2026-12-04 12:09:00',
    });
  });

  it('keeps quantity and address headlines renderable, and leaves other changes as plain text', () => {
    for (const row of CINDY_GIFT_BACKFILL_ROWS) {
      expect(row.sourceUrl).toBe(`https://app.clickup.com/t/${row.taskId}`);
      const parsed = parseGiftChange(row.tag, row.headline);
      if (row.tag === '改數量') {
        for (const clause of row.headline.split('、').map((part) => part.trim()).filter(Boolean)) {
          const arrow = clause.indexOf('→');
          expect(arrow).toBeGreaterThan(0);
          expect(clause.slice(arrow + 1).trim().length).toBeGreaterThan(0);
        }
        expect(parsed.plain).toBe('');
        expect(parsed.before.length).toBeGreaterThan(0);
        expect(parsed.after.length).toBeGreaterThan(0);
        continue;
      }
      if (row.tag === '改地址') {
        expect(row.headline.startsWith('地址改為：')).toBe(true);
        expect(row.headline.includes('→')).toBe(false);
        expect(parsed).toEqual({
          before: '',
          after: row.headline.replace(/^地址改為：/, '').trim(),
          plain: '',
        });
        continue;
      }
      expect(parsed).toEqual({ before: '', after: '', plain: row.headline });
    }
  });

  it('stores a clock only when the source stated one', () => {
    const clocks = CINDY_GIFT_BACKFILL_ROWS.filter((row) => eventClockTime(row.createdAt));
    expect(clocks.map((row) => [row.dedupeKey, eventClockTime(row.createdAt)])).toEqual([
      ['cindy-backfill:2026-11-25:10989:改地址', '12:11'],
      ['cindy-backfill:2026-11-27:12314:要改單', '16:23'],
      ['cindy-backfill:2026-12-02:12443:新訂單', '21:51'],
      ['cindy-backfill:2026-12-04:12391:要改單:afternoon-scan', '12:09'],
    ]);
    for (const row of CINDY_GIFT_BACKFILL_ROWS) {
      if (eventClockTime(row.createdAt)) {
        expect(row.createdAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
      } else {
        expect(row.createdAt).toBe(row.eventDate);
        expect(eventClockTime(row.createdAt)).toBe('');
      }
    }
  });
});

describe('planCindyGiftBackfill', () => {
  const first = CINDY_GIFT_BACKFILL_ROWS[0];

  it('links a ClickUp task id ahead of a same-user order number, and ignores a longer number', () => {
    const plan = planCindyGiftBackfill([first], [
      order({ id: 10, userId: 1, poNumber: '#12104', name: 'Other copy' }),
      order({ id: 11, userId: 1, taskId: 'z94x8e8u0a', name: 'Shirley Ho & Billy Yu' }),
      order({ id: 12, userId: 1, poNumber: '121041', name: '121041 Shirley' }),
      order({ id: 13, userId: 1, name: '123901 not this order' }),
    ]);
    expect(plan.inserts).toEqual([{ userId: 1, orderId: 11, row: first }]);
  });

  it('links an order number in po_number or at the start of the task name', () => {
    const plan = planCindyGiftBackfill([first], [
      order({ id: 4, userId: 7, name: '12104 - Shirley Ho & Billy Yu' }),
      order({ id: 8, userId: 7, poNumber: '12104', name: 'later duplicate' }),
    ]);
    expect(plan.inserts[0]).toMatchObject({ userId: 7, orderId: 4 });
  });

  it('gives the account with the most matches the still-unlinked changes, and holds new orders', () => {
    const change = CINDY_GIFT_BACKFILL_ROWS.find((row) => row.orderNumber === '9831') as CindyGiftBackfillRow;
    const fresh = CINDY_GIFT_BACKFILL_ROWS.find(
      (row) => row.tag === '新訂單' && row.orderNumber === '12390',
    ) as CindyGiftBackfillRow;
    const other = CINDY_GIFT_BACKFILL_ROWS.find((row) => row.orderNumber === '9178') as CindyGiftBackfillRow;
    const plan = planCindyGiftBackfill([first, change, fresh, other], [
      order({ id: 1, userId: 5, taskId: first.taskId }),
      order({ id: 2, userId: 5, taskId: change.taskId }),
      order({ id: 3, userId: 9, taskId: other.taskId }),
    ]);
    const user5 = plan.inserts.filter((item) => item.userId === 5);
    const user9 = plan.inserts.filter((item) => item.userId === 9);
    expect(user5.map((item) => item.row.dedupeKey)).toEqual([first.dedupeKey, change.dedupeKey, other.dedupeKey]);
    expect(user5.find((item) => item.row === other)?.orderId).toBeNull();
    expect(user5.some((item) => item.row.tag === '新訂單')).toBe(false);
    expect(user9).toEqual([{ userId: 9, orderId: 3, row: other }]);
    expect(plan.complete).toBe(false);
  });

  it('is complete once the primary account can link every new order', () => {
    const orders = CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '新訂單').map((row, index) =>
      order({ id: index + 1, userId: 4, taskId: row.taskId, poNumber: row.orderNumber }),
    );
    orders.push(order({ id: 50, userId: 4, taskId: CINDY_GIFT_BACKFILL_ROWS[0].taskId }));
    const plan = planCindyGiftBackfill(CINDY_GIFT_BACKFILL_ROWS, orders);
    expect(plan.complete).toBe(true);
    const linkedNew = plan.inserts.filter((item) => item.row.tag === '新訂單');
    expect(linkedNew).toHaveLength(6);
    expect(linkedNew.every((item) => item.orderId != null && item.userId === 4)).toBe(true);
    expect(plan.inserts).toHaveLength(29);
  });

  it('does nothing when no ClickUp order matches', () => {
    expect(planCindyGiftBackfill(CINDY_GIFT_BACKFILL_ROWS, [])).toEqual({ inserts: [], complete: false });
    expect(
      planCindyGiftBackfill(CINDY_GIFT_BACKFILL_ROWS, [order({ id: 1, userId: 2, poNumber: '1', name: 'manual' })]),
    ).toEqual({ inserts: [], complete: false });
  });
});

describe('stored new-order link suppresses the 14-day synthetic row', () => {
  function giftOrder(id: number): OpsSourceOrder {
    return {
      id,
      orderNumber: '12390',
      externalId: 'z94x8eekz0',
      name: 'Rita Leung & William Chung',
      status: 'OPEN',
      notes: '',
      deliveryDate: '',
      targetShipDate: '',
      targetOverridden: false,
      waybill: '',
      createdDate: '2026-11-24',
      sourceUrl: 'https://app.clickup.com/t/z94x8eekz0',
      waybillSynced: false,
    };
  }

  function stored(orderId: number | null): OpsStoredEvent {
    return {
      id: 41,
      orderId,
      tag: '新訂單',
      orderNumber: '12390',
      customerName: 'Rita Leung & William Chung',
      eventDate: '2026-11-24',
      headline: '新回禮訂單 45ml×150',
      sourceUrl: 'https://app.clickup.com/t/z94x8eekz0',
    };
  }

  function newOrderRows(orderId: number | null) {
    const page = buildOpsPageModel({
      wooOrders: [],
      giftRecent: [giftOrder(5)],
      events: [stored(orderId)],
      today: '2026-12-04',
      hour: 10,
      month: { year: 2026, month: 12 },
      nestieeConfigured: false,
      clickupConfigured: true,
    });
    return page.board.filter((row) => row.source === 'gift' && row.tag === '新訂單' && row.orderNumber === '12390');
  }

  it('keeps a single stored line when order_id is set', () => {
    const rows = newOrderRows(5);
    expect(rows.map((row) => row.key)).toEqual(['event-41']);
  });

  it('shows both lines when the stored event is not linked', () => {
    const rows = newOrderRows(null);
    expect(rows.map((row) => row.key).sort()).toEqual(['event-41', 'gift-new-5']);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const USER_A = 99961;
const USER_B = 99962;

describe.skipIf(!hasDb)('backfillCindyGiftUpdatesOnce', () => {
  beforeEach(async () => {
    await cleanup();
  });

  afterEach(async () => {
    await cleanup();
  });

  async function cleanup() {
    const db = (await import('./db')).default;
    await db.prepare('DELETE FROM ops_update_events WHERE user_id IN (?, ?)').run(USER_A, USER_B);
    await db.prepare('DELETE FROM orders WHERE user_id IN (?, ?)').run(USER_A, USER_B);
    await db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(USER_A, USER_B);
    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run(CINDY_GIFT_BACKFILL_MIGRATION);
  }

  async function addUser(id: number) {
    const db = (await import('./db')).default;
    await db
      .prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)')
      .run(id, `cindy-backfill-${id}@example.com`, 'hash', `Cindy ${id}`);
  }

  let orderSerial = 9961000;

  async function addOrder(userId: number, platform: string, po: string, taskId: string) {
    const db = (await import('./db')).default;
    orderSerial += 1;
    const reference = `ORD-${String(orderSerial).padStart(7, '0')}`;
    const result = await db
      .prepare(
        `INSERT INTO orders (user_id, name, source_platform, original_order_id, po_number, reference_number)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(userId, `${po} customer`, platform, taskId, po, reference);
    return Number(result.lastInsertRowid);
  }

  async function addClickUp(userId: number, po: string, taskId: string) {
    return addOrder(userId, 'clickup', po, taskId);
  }

  it('inserts each row once, links ClickUp orders, and does not rewrite a conflicting headline', async () => {
    const db = (await import('./db')).default;
    const { backfillCindyGiftUpdatesOnce } = await import('./ops-gift-cindy-backfill');
    await addUser(USER_A);
    await addUser(USER_B);
    const linked = new Map<string, number>();
    linked.set('12104', await addClickUp(USER_A, '12104', 'z94x8e8u0a'));
    for (const item of CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '新訂單')) {
      if (linked.has(item.orderNumber)) continue;
      linked.set(item.orderNumber, await addClickUp(USER_A, item.orderNumber, item.taskId));
    }
    await addClickUp(USER_B, '99999', 'not-a-cindy-task');
    const nestieeId = await addOrder(USER_A, 'nestiee', '12390', 'z94x8eekz0');

    const held = CINDY_GIFT_BACKFILL_ROWS[0];
    await db
      .prepare(
        `INSERT INTO ops_update_events (
           user_id, order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key, created_at
         ) VALUES (?, ?, 'gift', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        USER_A,
        linked.get('12104'),
        held.tag,
        held.orderNumber,
        held.customerName,
        held.eventDate,
        'KEEP THIS HEADLINE',
        held.sourceUrl,
        held.dedupeKey,
        held.createdAt,
      );

    const first = await backfillCindyGiftUpdatesOnce({ userId: USER_A });
    expect(first.applied).toBe(true);
    expect(first.inserted).toBe(28);

    const rows = (await db
      .prepare(
        `SELECT order_id, source, tag, order_number, customer_name, event_date, headline, source_url, dedupe_key, created_at
         FROM ops_update_events
         WHERE user_id = ?
         ORDER BY dedupe_key`,
      )
      .all(USER_A)) as {
      order_id: number | null;
      source: string;
      tag: string;
      order_number: string;
      customer_name: string;
      event_date: string;
      headline: string;
      source_url: string;
      dedupe_key: string;
      created_at: string;
    }[];
    expect(rows).toHaveLength(29);
    expect(rows.every((row) => row.source === 'gift')).toBe(true);
    expect(rows.map((row) => row.dedupe_key)).toEqual(
      [...CINDY_GIFT_BACKFILL_ROWS].map((row) => row.dedupeKey).sort(),
    );

    const kept = rows.find((row) => row.dedupe_key === held.dedupeKey);
    expect(kept?.headline).toBe('KEEP THIS HEADLINE');
    expect(Number(kept?.order_id)).toBe(linked.get('12104'));

    for (const item of CINDY_GIFT_BACKFILL_ROWS) {
      const saved = rows.find((row) => row.dedupe_key === item.dedupeKey);
      expect(saved?.tag).toBe(item.tag);
      expect(saved?.order_number).toBe(item.orderNumber);
      expect(saved?.customer_name).toBe(item.customerName);
      expect(saved?.event_date).toBe(item.eventDate);
      expect(saved?.source_url).toBe(item.sourceUrl);
      expect(saved?.created_at).toBe(item.createdAt);
      if (item.dedupeKey === held.dedupeKey) continue;
      expect(saved?.headline).toBe(item.headline);
      const expectedId = linked.get(item.orderNumber) ?? null;
      expect(saved?.order_id == null ? null : Number(saved.order_id)).toBe(expectedId);
    }
    expect(rows.some((row) => Number(row.order_id) === nestieeId)).toBe(false);

    const other = await db.prepare('SELECT COUNT(*)::int AS n FROM ops_update_events WHERE user_id = ?').get(USER_B);
    expect(Number((other as { n: number }).n)).toBe(0);

    const second = await backfillCindyGiftUpdatesOnce({ userId: USER_A });
    expect(second).toEqual({ inserted: 0, applied: false });
    const after = await db.prepare('SELECT COUNT(*)::int AS n FROM ops_update_events WHERE user_id = ?').get(USER_A);
    expect(Number((after as { n: number }).n)).toBe(29);

    const key = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(CINDY_GIFT_BACKFILL_MIGRATION);
    expect(key).toBeTruthy();
  });

  it('waits to record the migration until the six new orders can be linked', async () => {
    const db = (await import('./db')).default;
    const { backfillCindyGiftUpdatesOnce } = await import('./ops-gift-cindy-backfill');
    await addUser(USER_A);
    await addClickUp(USER_A, '12104', 'z94x8e8u0a');

    const waiting = await backfillCindyGiftUpdatesOnce({ userId: USER_A });
    expect(waiting.applied).toBe(false);
    expect(waiting.inserted).toBe(23);
    const early = (await db
      .prepare(`SELECT tag FROM ops_update_events WHERE user_id = ?`)
      .all(USER_A)) as { tag: string }[];
    expect(early).toHaveLength(23);
    expect(early.some((row) => row.tag === '新訂單')).toBe(false);
    const keyEarly = await db
      .prepare('SELECT key FROM app_migrations WHERE key = ?')
      .get(CINDY_GIFT_BACKFILL_MIGRATION);
    expect(keyEarly).toBeUndefined();

    const seen = new Set<string>();
    for (const item of CINDY_GIFT_BACKFILL_ROWS.filter((row) => row.tag === '新訂單')) {
      if (seen.has(item.orderNumber)) continue;
      seen.add(item.orderNumber);
      await addClickUp(USER_A, item.orderNumber, item.taskId);
    }
    const finished = await backfillCindyGiftUpdatesOnce({ userId: USER_A });
    expect(finished).toEqual({ inserted: 6, applied: true });
    const tags = (await db
      .prepare(`SELECT tag, order_id FROM ops_update_events WHERE user_id = ? AND tag = '新訂單'`)
      .all(USER_A)) as { tag: string; order_id: number | null }[];
    expect(tags).toHaveLength(6);
    expect(tags.every((row) => row.order_id != null)).toBe(true);

    const again = await backfillCindyGiftUpdatesOnce({ userId: USER_A });
    expect(again).toEqual({ inserted: 0, applied: false });
  });
});
