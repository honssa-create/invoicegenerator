import { describe, expect, it } from 'vitest';
import { sectionForApiPath, sectionForPagePath } from './permissions';
import {
  OPS_TARGET_SHIP_OFFSET_DAYS,
  buildOpsFeed,
  filterOpsFeed,
  filterOpsFeedByDate,
  filterOpsFeedByTags,
  formatOpsDateFromQuery,
  formatOpsDateToQuery,
  hkYmdFromInstant,
  opsFeedDayInDateRange,
  parseOpsDateFilter,
  formatOpsTagQuery,
  opsFeedTagChips,
  opsShipFocusCounts,
  opsShipWindow,
  parseOpsTagFilter,
  toggleOpsTagFilter,
  buildOpsPageModel,
  buildWeddingGiftUpdateEvents,
  formatGiftQuantityHeadline,
  opsUpdateTagStyle,
  classifyAddressUpdate,
  presentAddressUpdate,
  presentQuantityChange,
  eventClockTime,
  extractWooWaybill,
  filterBoardRows,
  formatCalendarDayLabel,
  formatGiftUpdateDetail,
  groupGiftUpdatesByDay,
  isGiftChangeTag,
  scopeOpsDashboard,
  formatRescheduleLine,
  hkClock,
  isOverdueUnshipped,
  isWaybillStatusAnomaly,
  nestieeWaybill,
  resolveTargetShipDate,
  type OpsBoardRow,
  type OpsSourceOrder,
  type OpsStoredEvent,
} from './ops-updates';

const WAYBILL = 'SF1234567890123';

function woo(partial: Partial<OpsSourceOrder> & Pick<OpsSourceOrder, 'id' | 'targetShipDate'>): OpsSourceOrder {
  return {
    orderNumber: String(partial.id + 1000),
    externalId: String(partial.id),
    name: `Customer ${partial.id}`,
    status: 'processing',
    notes: '',
    deliveryDate: '',
    targetOverridden: false,
    waybill: '',
    createdDate: '2026-12-01',
    sourceUrl: `https://nestiee.com.hk/wp-admin/admin.php?page=wc-orders&action=edit&id=${partial.id}`,
    waybillSynced: false,
    ...partial,
  };
}

describe('target ship date', () => {
  it('marks the delivery date itself, not delivery minus 1 and not arrival minus 2', () => {
    expect(OPS_TARGET_SHIP_OFFSET_DAYS).toBe(0);
    const resolved = resolveTargetShipDate({ client_delivery_date: '2026-12-16' }, null);
    expect(resolved.deliveryDate).toBe('2026-12-16');
    expect(resolved.targetShipDate).toBe('2026-12-16');
    expect(resolved.overridden).toBe(false);
    expect(resolved.targetShipDate).not.toBe('2026-12-15');
    expect(resolved.targetShipDate).not.toBe('2026-12-14');
  });

  it('honours a different offset when the caller passes one', () => {
    const resolved = resolveTargetShipDate({ due_date: '2026-12-15' }, null, 3);
    expect(resolved.targetShipDate).toBe('2026-12-12');
  });

  it('prefers a staff target-ship override over the delivery date', () => {
    const resolved = resolveTargetShipDate(
      { due_date: '2026-12-15', ops_target_ship_date: '2026-12-18' },
      '2026-12-15',
    );
    expect(resolved.overridden).toBe(true);
    expect(resolved.deliveryDate).toBe('2026-12-15');
    expect(resolved.targetShipDate).toBe('2026-12-18');
  });
});

describe('今日送貨 and 明日送貨 on 2026-12-15', () => {
  const today = '2026-12-15';

  function marked(fields: Record<string, unknown>, dueColumn?: string | null) {
    const resolved = resolveTargetShipDate(fields, dueColumn);
    return { ...resolved, window: opsShipWindow(resolved.targetShipDate, today) };
  }

  it('leaves #11985 and stored #12327 off 今日送貨 when delivery is 2026-12-16', () => {
    const marjorie = marked(
      { client_delivery_date: '2026-12-16', due_date: '2026-12-16' },
      '2026-12-16',
    );
    const natalie = marked({ due_date: '2026-12-16' }, '2026-12-16');
    expect(marjorie.deliveryDate).toBe('2026-12-16');
    expect(marjorie.targetShipDate).toBe('2026-12-16');
    expect(marjorie.window).toBe('tomorrow');
    expect(natalie.targetShipDate).toBe('2026-12-16');
    expect(natalie.window).toBe('tomorrow');
  });

  it('marks delivery today as 今日送貨 and delivery tomorrow as 明日送貨', () => {
    expect(marked({ client_delivery_date: '2026-12-15' }, null).window).toBe('today');
    expect(marked({ due_date: '2026-12-16' }, null).window).toBe('tomorrow');
    expect(marked({ client_delivery_date: '2026-12-17' }, null).window).toBe('');
  });

  it('keeps a staff ops_target_ship_date for wedding and online orders', () => {
    const wedding = marked(
      { client_delivery_date: '2026-12-18', ops_target_ship_date: '2026-12-15' },
      '2026-12-18',
    );
    const online = marked({ due_date: '2026-12-20', ops_target_ship_date: '2026-12-16' }, '2026-12-20');
    expect(wedding.overridden).toBe(true);
    expect(wedding.window).toBe('today');
    expect(online.overridden).toBe(true);
    expect(online.targetShipDate).toBe('2026-12-16');
    expect(online.window).toBe('tomorrow');
  });

  it('filters and counts wedding rows and online 今日要寄 from the delivery date', () => {
    const gifts = [
      { id: 11985, number: '11985', name: 'Marjorie & Marchi wong', delivery: '2026-12-16' },
      { id: 12327, number: '12327', name: 'Natalie Wong', delivery: '2026-12-16' },
      { id: 1, number: '13001', name: 'Today Guest', delivery: '2026-12-15' },
    ];
    const onlineShip = resolveTargetShipDate({ due_date: '2026-12-16' }, '2026-12-16');
    const page = buildOpsPageModel({
      wooOrders: [
        woo({
          id: 50,
          orderNumber: '9001',
          name: 'Online Guest',
          deliveryDate: onlineShip.deliveryDate,
          targetShipDate: onlineShip.targetShipDate,
          status: 'processing',
        }),
      ],
      giftRecent: [],
      events: gifts.map((row, index) => ({
        id: index + 1,
        orderId: row.id,
        tag: '新訂單',
        orderNumber: row.number,
        customerName: row.name,
        eventDate: '2026-12-14',
        headline: '新回禮訂單',
        sourceUrl: '',
      })),
      today,
      hour: 10,
      month: { year: 2026, month: 12 },
      nestieeConfigured: true,
      clickupConfigured: true,
      orderShipDates: Object.fromEntries(
        gifts.map((row) => [
          row.id,
          resolveTargetShipDate(
            { client_delivery_date: row.delivery, due_date: row.delivery },
            row.delivery,
          ).targetShipDate,
        ]),
      ),
    });

    expect(page.board.find((row) => row.orderNumber === '9001')?.tag).toBe('明日要寄');
    expect(page.board.some((row) => row.orderNumber === '9001' && row.tag === '今日要寄')).toBe(false);

    const days = buildOpsFeed({
      giftRows: page.board.filter((row) => row.source === 'gift'),
      reschedules: [],
      today,
      chip: 'all',
    });
    expect(opsShipFocusCounts(days, today)).toEqual({ today: 1, tomorrow: 2 });
    expect(filterOpsFeed(days, { ship: ['today'], today }).flatMap((day) => day.rows).map((row) => row.orderLabel)).toEqual([
      '#13001 Today Guest',
    ]);
    expect(
      filterOpsFeed(days, { ship: ['tomorrow'], today })
        .flatMap((day) => day.rows)
        .map((row) => row.orderLabel)
        .sort(),
    ).toEqual(['#11985 Marjorie & Marchi wong', '#12327 Natalie Wong']);
  });
});

describe('waybill anomaly', () => {
  it('flags a waybill when the synced status is not shipped or completed', () => {
    expect(isWaybillStatusAnomaly({ waybill: WAYBILL, status: 'processing' })).toBe(true);
    expect(isWaybillStatusAnomaly({ waybill: WAYBILL, status: 'on-hold' })).toBe(true);
    expect(isWaybillStatusAnomaly({ waybill: WAYBILL, status: 'pending payment' })).toBe(true);
  });

  it('does not flag shipped or completed orders, or orders with no waybill', () => {
    expect(isWaybillStatusAnomaly({ waybill: WAYBILL, status: 'shipped' })).toBe(false);
    expect(isWaybillStatusAnomaly({ waybill: WAYBILL, status: 'completed' })).toBe(false);
    expect(isWaybillStatusAnomaly({ waybill: '', status: 'processing' })).toBe(false);
  });

  it('reads Woo shipment-tracking meta, including a JSON string', () => {
    expect(
      extractWooWaybill({
        meta_data: [
          {
            key: '_wc_shipment_tracking_items',
            value: [{ tracking_number: '' }, { tracking_number: WAYBILL }],
          },
        ],
      }),
    ).toBe(WAYBILL);
    expect(
      extractWooWaybill({
        meta_data: [
          {
            key: '_wc_shipment_tracking_items',
            value: JSON.stringify([{ tracking_number: 'SF9876543210987' }]),
          },
        ],
      }),
    ).toBe('SF9876543210987');
  });

  it('reads a plain waybill meta key and ignores junk', () => {
    expect(
      extractWooWaybill({
        meta_data: [{ key: 'sf_waybill', value: WAYBILL }],
      }),
    ).toBe(WAYBILL);
    expect(
      extractWooWaybill({
        meta_data: [{ key: 'tracking_number', value: 'nope' }],
      }),
    ).toBe('');
    expect(extractWooWaybill({ meta_data: [] })).toBe('');
    expect(extractWooWaybill(null)).toBe('');
  });

  it('falls back to a local SF tracking number when Woo meta has not been stored', () => {
    expect(nestieeWaybill({ tracking_no: WAYBILL })).toBe(WAYBILL);
    expect(nestieeWaybill({ woo_waybill: WAYBILL, tracking_no: 'SF1111111111111' })).toBe(WAYBILL);
    expect(nestieeWaybill({ tracking_no: 'call customer' })).toBe('');
  });
});

describe('reschedule line and cutoff', () => {
  it('formats the reschedule log line', () => {
    expect(formatRescheduleLine('1045', '2026-12-10', '2026-12-18')).toBe(
      '[WOO改期] 訂單 #1045 由 12/10 改為 12/18 寄出',
    );
    expect(formatRescheduleLine('#1045', '2026-12-08', '2026-12-09')).toBe(
      '[WOO改期] 訂單 #1045 由 12/8 改為 12/9 寄出',
    );
  });

  it('turns today red only at 16:00 Hong Kong, and earlier dates immediately', () => {
    expect(
      isOverdueUnshipped({ targetShipDate: '2026-12-04', status: 'processing', today: '2026-12-04', hour: 15 }),
    ).toBe(false);
    expect(
      isOverdueUnshipped({ targetShipDate: '2026-12-04', status: 'processing', today: '2026-12-04', hour: 16 }),
    ).toBe(true);
    expect(
      isOverdueUnshipped({ targetShipDate: '2026-12-03', status: 'processing', today: '2026-12-04', hour: 9 }),
    ).toBe(true);
    expect(
      isOverdueUnshipped({ targetShipDate: '2026-12-04', status: 'shipped', today: '2026-12-04', hour: 18 }),
    ).toBe(false);
  });

  it('reads a fixed instant in Asia/Hong_Kong', () => {
    const clock = hkClock(new Date('2026-12-04T07:30:00.000Z'));
    expect(clock.ymd).toBe('2026-12-04');
    expect(clock.hour).toBe(15);
    expect(clock.minute).toBe(30);
  });
});

describe('wedding gift updates', () => {
  it('tags a new order once and does not also tag the initial quantity', () => {
    expect(
      buildWeddingGiftUpdateEvents({
        inserted: true,
        nextAddress: '九龍尖沙咀廣東道1號',
        nextFields: { qty_osmanthus: '50' },
      }),
    ).toEqual([{ tag: '新訂單', headline: '新回禮訂單', signature: 'new' }]);
  });

  it('tags a quantity change and keeps the address on an address change', () => {
    const events = buildWeddingGiftUpdateEvents({
      inserted: false,
      previousAddress: '九龍舊址',
      nextAddress: '九龍尖沙咀廣東道1號',
      previousFields: { qty_osmanthus: '50', qty_rock_sugar: '10' },
      nextFields: { qty_osmanthus: '70', qty_rock_sugar: '10' },
    });
    expect(events.map((event) => event.tag)).toEqual(['改數量', '改地址']);
    expect(events[0].headline).toBe('加單 20樽（60→80）、桂花 50→70');
    expect(events[0].signature).toBe('qty_osmanthus:70');
    expect(events[1].headline).toContain('九龍尖沙咀廣東道1號');
  });

  it('includes an unchanged flavor in the bottle total and keeps a size label', () => {
    const events = buildWeddingGiftUpdateEvents({
      inserted: false,
      previousAddress: '九龍',
      nextAddress: '九龍',
      previousFields: { qty_osmanthus: '292', qty_rock_sugar: '20', bottle_capacity: '45g' },
      nextFields: { qty_osmanthus: '312', qty_rock_sugar: '20', bottle_capacity: '45g' },
    });
    expect(events).toEqual([
      {
        tag: '改數量',
        headline: '加單 20樽（312→332）、45g：桂花 292→312',
        signature: 'qty_osmanthus:312',
      },
    ]);
  });

  it('writes a decrease with the order total and does not call it 加單', () => {
    const events = buildWeddingGiftUpdateEvents({
      inserted: false,
      previousFields: { qty_rock_sugar: '192' },
      nextFields: { qty_rock_sugar: '180' },
    });
    expect(events[0].tag).toBe('改數量');
    expect(events[0].headline).toBe('減單 12樽（192→180）、冰糖 192→180');
  });

  it('emits nothing when quantity and address are unchanged', () => {
    expect(
      buildWeddingGiftUpdateEvents({
        inserted: false,
        previousAddress: '九龍尖沙咀',
        nextAddress: '九龍尖沙咀',
        previousFields: { qty_red_date: '4' },
        nextFields: { qty_red_date: '4' },
      }),
    ).toEqual([]);
  });
});

describe('ops page model', () => {
  const today = '2026-12-04';
  const orders: OpsSourceOrder[] = [
    woo({
      id: 1,
      orderNumber: '1045',
      name: 'Ada',
      targetShipDate: today,
      deliveryDate: '2026-12-05',
      notes: '門市自取',
      waybill: WAYBILL,
      waybillSynced: true,
    }),
    woo({
      id: 2,
      orderNumber: '1046',
      name: 'Ben',
      targetShipDate: '2026-12-05',
      deliveryDate: '2026-12-06',
      status: 'processing',
    }),
    woo({
      id: 3,
      orderNumber: '1047',
      name: 'Already sent',
      targetShipDate: today,
      deliveryDate: '2026-12-05',
      status: 'shipped',
      waybill: 'SF9999999999999',
      waybillSynced: true,
    }),
    woo({
      id: 4,
      orderNumber: '1048',
      name: 'Later',
      targetShipDate: '2026-12-15',
      deliveryDate: '2026-12-16',
    }),
  ];

  function model(hour = 10, events: OpsStoredEvent[] = []) {
    return buildOpsPageModel({
      wooOrders: orders,
      giftRecent: [
        {
          id: 9,
          orderNumber: 'W-88',
          externalId: 'task88',
          name: 'Chan',
          status: 'OPEN',
          notes: '',
          deliveryDate: '',
          targetShipDate: '',
          targetOverridden: false,
          waybill: '',
          createdDate: '2026-12-02',
          sourceUrl: 'https://app.clickup.com/t/task88',
          waybillSynced: false,
        },
      ],
      events,
      today,
      hour,
      month: { year: 2026, month: 12 },
      nestieeConfigured: true,
      clickupConfigured: true,
    });
  }

  it('pins today-unshipped orders and keeps shipped orders off that pin', () => {
    const page = model();
    expect(page.wooOrders.map((row) => row.orderNumber)).toEqual(['1045', '1047', '1046', '1048']);
    expect(page.wooOrders[0].pinned).toBe(true);
    expect(page.wooOrders[1].pinned).toBe(false);
    expect(page.wooOrders.slice(1).every((row) => !row.pinned)).toBe(true);
    const processing = scopeOpsDashboard(page, 'all');
    expect(processing.wooOrders.map((row) => row.orderNumber)).toEqual(['1045', '1046', '1048']);
    expect(page.anomalies.map((row) => row.orderNumber)).toEqual(['1045']);
    expect(page.board.some((row) => row.tag === '異常')).toBe(false);
    expect(page.board.find((row) => row.orderNumber === '1045')?.tag).toBe('今日要寄');
    expect(page.board.find((row) => row.orderNumber === '1046')?.tag).toBe('明日要寄');
  });

  it('marks today red only after the cutoff and counts ship days on the calendar', () => {
    expect(model(10).wooOrders[0].overdue).toBe(false);
    expect(model(10).wooOrders[0].tone).toBe('today');
    expect(model(16).wooOrders[0].overdue).toBe(true);
    expect(model(16).wooOrders[0].tone).toBe('overdue');
    const dec15 = model().calendar.days.find((day) => day.date === '2026-12-15');
    expect(dec15?.count).toBe(1);
    expect(dec15?.label).toBe('12月15日（1單）');
    expect(formatCalendarDayLabel('2026-12-15', 5)).toBe('12月15日（5單）');
    const todayCell = model().calendar.days.find((day) => day.date === today);
    expect(todayCell?.count).toBe(2);
  });

  it('shows 回禮 quantity and address tags with a ClickUp link, separate from Woo rows', () => {
    const events: OpsStoredEvent[] = [
      {
        id: 7,
        orderId: 20,
        tag: '改地址',
        orderNumber: 'W-20',
        customerName: 'Lee',
        eventDate: '2026-12-04',
        headline: '地址改為：九龍尖沙咀廣東道1號',
        sourceUrl: 'https://app.clickup.com/t/abc',
      },
    ];
    const page = model(10, events);
    const address = page.board.find((row) => row.tag === '改地址');
    expect(address?.headline).toContain('九龍尖沙咀廣東道1號');
    expect(address?.sourceUrl).toBe('https://app.clickup.com/t/abc');
    expect(address?.tone).toBe('change');
    expect(page.board.some((row) => row.tag === '新訂單' && row.orderNumber === 'W-88')).toBe(true);
    expect(filterBoardRows(page.board, 'gift').every((row) => row.source === 'gift')).toBe(true);
    expect(filterBoardRows(page.board, 'woo').every((row) => row.source === 'woo')).toBe(true);
  });

  it('scopes the whole dashboard, and 回禮 does not keep Woo anomalies', () => {
    const page = model(10, [
      {
        id: 7,
        orderId: 20,
        tag: '改地址',
        orderNumber: 'W-20',
        customerName: 'Lee',
        eventDate: '2026-12-04',
        headline: '地址改為：九龍尖沙咀廣東道1號',
        sourceUrl: 'https://app.clickup.com/t/abc',
      },
    ]);
    const gift = scopeOpsDashboard(page, 'gift');
    expect(gift.anomalies).toEqual([]);
    expect(gift.explainWooAnomaly).toBe(false);
    expect(gift.showWooSections).toBe(false);
    expect(gift.board.every((row) => row.source === 'gift')).toBe(true);
    expect(gift.summaryParts.map((part) => part.label)).toEqual(['回禮更新', '異常']);
    expect(gift.summaryParts.find((part) => part.label === '今日要寄')).toBeUndefined();

    const woo = scopeOpsDashboard(page, 'woo');
    expect(woo.showWooSections).toBe(true);
    expect(woo.anomalies.map((row) => row.orderNumber)).toEqual(['1045']);
    expect(woo.board.every((row) => row.source === 'woo')).toBe(true);
    expect(woo.summaryParts.map((part) => part.label)).toEqual(['今日要寄', '明日要寄', '異常']);

    const all = scopeOpsDashboard(page, 'all');
    expect(all.showWooSections).toBe(true);
    expect(all.anomalies.map((row) => row.orderNumber)).toEqual(['1045']);
    expect(all.summaryParts.map((part) => part.label)).toEqual(['今日要寄', '明日要寄', '異常', '回禮更新']);
  });

  it('defaults online lists to processing and can switch to another stored status', () => {
    const page = model(10, [
      {
        id: 7,
        orderId: 20,
        tag: '改地址',
        orderNumber: 'W-20',
        customerName: 'Lee',
        eventDate: '2026-12-04',
        headline: '地址改為：九龍尖沙咀廣東道1號',
        sourceUrl: 'https://app.clickup.com/t/abc',
      },
    ]);
    const held = {
      ...page,
      wooOrders: [
        ...page.wooOrders,
        {
          ...page.wooOrders[0],
          orderId: 8,
          orderNumber: '1090',
          name: 'On hold',
          status: 'on-hold',
          pinned: true,
        },
      ],
      anomalies: [
        ...page.anomalies,
        { ...page.anomalies[0], orderId: 8, orderNumber: '1090', status: 'on-hold' },
      ],
      board: [
        ...page.board,
        {
          ...page.board.find((row) => row.source === 'woo')!,
          key: 'woo-today-8',
          orderId: 8,
          orderNumber: '1090',
          name: 'On hold',
          status: 'on-hold',
        },
      ],
    };
    const processing = scopeOpsDashboard(held, 'all', 'processing');
    expect(processing.wooOrders.map((row) => row.orderNumber)).not.toContain('1090');
    expect(processing.wooOrders.map((row) => row.orderNumber)).not.toContain('1047');
    expect(processing.anomalies.map((row) => row.orderNumber)).toEqual(['1045']);
    expect(processing.board.filter((row) => row.source === 'woo').every((row) => row.status === 'processing')).toBe(true);
    expect(processing.board.some((row) => row.orderNumber === 'W-20')).toBe(true);

    const heldOnly = scopeOpsDashboard(held, 'woo', 'on-hold');
    expect(heldOnly.wooOrders.map((row) => row.orderNumber)).toEqual(['1090']);
    expect(heldOnly.anomalies.map((row) => row.orderNumber)).toEqual(['1090']);
    expect(heldOnly.board.every((row) => row.source === 'woo' && row.status === 'on-hold')).toBe(true);
    expect(heldOnly.summaryParts.find((part) => part.label === '回禮更新')).toBeUndefined();

    const shipped = scopeOpsDashboard(held, 'all', 'shipped');
    expect(shipped.wooOrders.map((row) => row.orderNumber)).toEqual(['1047']);
    expect(shipped.anomalies).toEqual([]);
    expect(shipped.board.filter((row) => row.source === 'woo')).toEqual([]);
    expect(shipped.board.some((row) => row.source === 'gift')).toBe(true);
  });
});

describe('gift daily updates', () => {
  it('groups by the update date, newest day first, and keeps a stored time', () => {
    const days = groupGiftUpdatesByDay([
      {
        key: 'a',
        source: 'gift',
        orderId: 1,
        orderNumber: 'W-20',
        name: 'Lee',
        date: '2026-12-04',
        tag: '改地址',
        headline: '地址改為：九龍尖沙咀廣東道1號',
        sourceUrl: 'https://app.clickup.com/t/a',
        localUrl: '/orders/1',
        tone: 'change',
        eventTime: '11:24',
      },
      {
        key: 'b',
        source: 'gift',
        orderId: 2,
        orderNumber: 'W-88',
        name: 'Chan Tai Man',
        date: '2026-12-03',
        tag: '新訂單',
        headline: '新回禮訂單',
        sourceUrl: 'https://app.clickup.com/t/b',
        localUrl: '/orders/2',
        tone: 'plain',
      },
      {
        key: 'c',
        source: 'gift',
        orderId: 1,
        orderNumber: 'W-20',
        name: 'Lee',
        date: '2026-12-04',
        tag: '改數量',
        headline: '桂花 20→30樽',
        sourceUrl: 'https://app.clickup.com/t/a',
        localUrl: '/orders/1',
        tone: 'change',
        eventTime: '09:05',
      },
    ]);
    expect(days.map((day) => day.date)).toEqual(['2026-12-04', '2026-12-03']);
    expect(days[0].heading).toBe('2026年12月4日');
    expect(days[0].rows.map((row) => row.eventTime)).toEqual(['11:24', '09:05']);
    expect(days[1].rows[0].eventTime).toBeUndefined();
    expect(formatGiftUpdateDetail(days[0].rows[1])).toBe('#W-20 Lee｜改數量｜桂花 20→30樽');
    expect(formatGiftUpdateDetail(days[1].rows[0])).toBe('#W-88 Chan Tai Man｜新訂單｜新回禮訂單');
    expect(isGiftChangeTag('改地址')).toBe(true);
    expect(isGiftChangeTag('新訂單')).toBe(false);
  });

  it('does not invent a clock time from a date-only value', () => {
    expect(eventClockTime('2026-12-04')).toBe('');
    expect(eventClockTime('2026-12-04 09:15:00')).toBe('09:15');
  });

  it('keeps online rows on 全部 and puts gift updates only in the daily groups', () => {
    const row = (partial: Partial<OpsBoardRow> & Pick<OpsBoardRow, 'key' | 'source'>): OpsBoardRow => ({
      orderId: 1,
      orderNumber: '1',
      name: 'A',
      date: '2026-12-04',
      tag: partial.source === 'woo' ? '今日要寄' : '新訂單',
      headline: 'x',
      sourceUrl: '',
      localUrl: '',
      tone: 'plain',
      status: partial.source === 'woo' ? 'processing' : undefined,
      ...partial,
    });
    const page = {
      anomalies: [],
      board: [row({ key: 'w', source: 'woo' }), row({ key: 'g', source: 'gift', tag: '改地址', headline: '地址改為：九龍' })],
      summary: { todayShip: 1, tomorrowShip: 0, anomalies: 0, giftUpdates: 1 },
      wooOrders: [],
    };
    const all = scopeOpsDashboard(page, 'all', 'all');
    expect(all.onlineBoard.map((item) => item.key)).toEqual(['w']);
    expect(all.showGiftDaily).toBe(true);
    expect(all.giftDays.flatMap((day) => day.rows).map((item) => item.key)).toEqual(['g']);
    const gift = scopeOpsDashboard(page, 'gift', 'all');
    expect(gift.onlineBoard).toEqual([]);
    expect(gift.showGiftDaily).toBe(true);
    expect(gift.giftDays.flatMap((day) => day.rows).some((item) => item.source === 'woo')).toBe(false);
  });
});

describe('ops update feed', () => {
  const gift: OpsBoardRow[] = [
    {
      key: 'addr',
      source: 'gift',
      orderId: 1,
      orderNumber: 'W-20',
      name: 'Lee',
      date: '2026-12-04',
      tag: '改地址',
      headline: '地址改為：九龍尖沙咀廣東道1號',
      sourceUrl: 'https://app.clickup.com/t/a',
      localUrl: '',
      tone: 'change',
      eventTime: '11:19',
    },
    {
      key: 'qty',
      source: 'gift',
      orderId: 2,
      orderNumber: 'W-88',
      name: 'Chan Tai Man',
      date: '2026-12-03',
      tag: '改數量',
      headline: '桂花 20→30樽',
      sourceUrl: 'https://app.clickup.com/t/b',
      localUrl: '',
      tone: 'change',
      eventTime: '09:15',
    },
    {
      key: 'new',
      source: 'gift',
      orderId: 2,
      orderNumber: 'W-88',
      name: 'Chan Tai Man',
      date: '2026-12-04',
      tag: '新訂單',
      headline: '新回禮訂單',
      sourceUrl: 'https://app.clickup.com/t/b',
      localUrl: '',
      tone: 'plain',
    },
  ];

  it('groups newest day first and labels today without inventing a time', () => {
    const days = buildOpsFeed({
      giftRows: gift,
      reschedules: [
        {
          id: 9,
          orderNumber: '1046',
          customerName: 'Ben Wong',
          fromDate: '2026-12-05',
          toDate: '2026-12-18',
          createdAt: '2026-12-04 11:38:00',
        },
      ],
      today: '2026-12-04',
      chip: 'all',
    });
    expect(days.map((day) => day.heading)).toEqual(['今日 · 2026年12月4日', '昨日 · 2026年12月3日']);
    const todayRows = days[0].rows;
    expect(todayRows.map((row) => row.orderLabel)).toEqual(['#1046 Ben Wong', '#W-20 Lee', '#W-88 Chan Tai Man']);
    const lee = todayRows.find((row) => row.orderLabel === '#W-20 Lee');
    expect(lee?.time).toBe('11:19');
    expect(lee?.tags).toEqual(['改地址']);
    expect(lee?.lines.map((line) => line.text)).toEqual(['改地址 九龍尖沙咀廣東道1號']);
    const chan = todayRows.find((row) => row.orderLabel === '#W-88 Chan Tai Man');
    expect(chan?.time).toBe('');
    expect(chan?.tags).toEqual(['新訂單']);
    expect(chan?.lines[0].text).toBe('新回禮訂單');
    expect(chan?.lines[0].emphasize).toBe(false);
    const woo = todayRows.find((row) => row.category === 'WOO改期');
    expect(woo?.orderLabel).toBe('#1046 Ben Wong');
    expect(woo?.lines[0].text).toBe('改期 12/5 → 12/18');
    expect(woo?.tags).toEqual(['改期']);
    expect(woo?.sourceUrl).toBe('');
    expect(woo?.time).toBe('11:38');
    expect(days[1].rows).toHaveLength(1);
    expect(days[1].rows[0].tags).toEqual(['加單']);
    expect(days[1].rows[0].lines[0].text).toBe('加單 10樽、桂花 20→30');
    expect(days[1].rows[0].lines[0].emphasize).toBe(true);
    expect(days[1].rows[0].lines[0].text).not.toContain('（20→30）');
    expect(days.some((day) => day.rows.some((row) => row.sample))).toBe(false);
  });

  it('shows the labeled rule sample only on the 規則 chip', () => {
    const rules = buildOpsFeed({ giftRows: gift, reschedules: [], today: '2026-12-04', chip: 'rule' });
    expect(rules[0].rows).toHaveLength(1);
    expect(rules[0].rows[0].sample).toBe(true);
    expect(rules[0].rows[0].category).toBe('規則');
    expect(rules[0].rows[0].lines[0].text).toContain('示例');
    expect(rules[0].rows[0].time).toBe('');
    const wooOnly = buildOpsFeed({ giftRows: gift, reschedules: [], today: '2026-12-04', chip: 'woo' });
    expect(wooOnly).toEqual([]);
  });

  it('groups the same order on the same Hong Kong day and leaves other orders alone', () => {
    const address =
      '63883025 banquet duty 118-130 NATHAN ROAD, TSIMSHATSUI, KOWLOON HONG KONG 美麗華酒店18樓 4號宴會廳';
    const days = buildOpsFeed({
      giftRows: [
        {
          key: 'addr',
          source: 'gift',
          orderId: 94,
          orderNumber: 'z94v8egmu5',
          name: 'Yam Ching & Jacky Lam',
          date: '2026-12-07',
          tag: '改地址',
          headline: `地址改為：${address}`,
          sourceUrl: 'https://app.clickup.com/t/z94v8egmu5',
          localUrl: '/orders/94',
          tone: 'change',
          eventTime: '14:17',
        },
        {
          key: 'new',
          source: 'gift',
          orderId: 94,
          orderNumber: '#z94v8egmu5',
          name: 'Yam Ching & Jacky Lam',
          date: '2026-12-07',
          tag: '新訂單',
          headline: '新回禮訂單',
          sourceUrl: 'https://app.clickup.com/t/z94v8egmu5',
          localUrl: '/orders/94',
          tone: 'plain',
          eventTime: '13:02',
        },
        {
          key: 'other',
          source: 'gift',
          orderId: 95,
          orderNumber: 'z94other',
          name: 'Other Couple',
          date: '2026-12-07',
          tag: '新訂單',
          headline: '新回禮訂單',
          sourceUrl: 'https://app.clickup.com/t/z94other',
          localUrl: '',
          tone: 'plain',
          eventTime: '15:00',
        },
        {
          key: 'next-day',
          source: 'gift',
          orderId: 94,
          orderNumber: 'z94v8egmu5',
          name: 'Yam Ching & Jacky Lam',
          date: '2026-12-08',
          tag: '改數量',
          headline: '加單 20樽（312→332）、桂花 292→312',
          sourceUrl: 'https://app.clickup.com/t/z94v8egmu5',
          localUrl: '',
          tone: 'change',
          eventTime: '09:10',
        },
      ],
      reschedules: [],
      today: '2026-12-08',
      chip: 'all',
    });
    const sameDay = days.find((day) => day.date === '2026-12-07');
    expect(sameDay?.rows).toHaveLength(2);
    const grouped = sameDay?.rows.find((row) => row.orderLabel.includes('Yam Ching'));
    expect(grouped?.time).toBe('13:02–14:17');
    expect(grouped?.tags).toEqual(['新訂單', '改地址']);
    expect(grouped?.lines.map((line) => line.text)).toEqual(['新回禮訂單', `改地址 ${address}`]);
    expect(grouped?.sourceUrl).toBe('https://app.clickup.com/t/z94v8egmu5');
    expect(sameDay?.rows.find((row) => row.orderLabel.includes('Other'))?.lines).toHaveLength(1);
    const nextDay = days.find((day) => day.date === '2026-12-08');
    expect(nextDay?.rows).toHaveLength(1);
    expect(nextDay?.rows[0].tags).toEqual(['加單']);
    expect(nextDay?.rows[0].lines[0].text).toBe('加單 20樽（312→332）、桂花 292→312');
    expect(nextDay?.rows[0].lines[0].emphasize).toBe(true);
  });
});

describe('quantity change presentation', () => {
  it('keeps order totals when the headline already has them, and does not invent them from one flavor', () => {
    expect(presentQuantityChange('加單 20樽（312→332）、桂花 292→312')).toMatchObject({
      tag: '加單',
      text: '加單 20樽（312→332）、桂花 292→312',
      hasOrderTotal: true,
      emphasize: true,
    });
    expect(presentQuantityChange('桂花 50→70樽')).toEqual({
      tag: '加單',
      text: '加單 20樽、桂花 50→70',
      emphasize: true,
      hasOrderTotal: false,
    });
    expect(presentQuantityChange('加單 80樽、冰糖 0→0、桂花 0→0、紅棗 0→80')).toEqual({
      tag: '加單',
      text: '加單 80樽、冰糖 0→0、桂花 0→0、紅棗 0→80（0→80）',
      emphasize: true,
      hasOrderTotal: true,
    });
    expect(presentQuantityChange('冰糖 100→100、桂花 100→140、紅棗 100→120').text).toBe(
      '加單 60樽、冰糖 100→100、桂花 100→140、紅棗 100→120（300→360）',
    );
    expect(presentQuantityChange('加單100樽 240→340樽')).toMatchObject({
      tag: '加單',
      text: '加單 100樽（240→340）',
      hasOrderTotal: true,
    });
    expect(presentQuantityChange('加單10樽 70→80樽').text).toBe('加單 10樽（70→80）');
    expect(presentQuantityChange('加單 35樽 65→100樽（味道確認桂花）').text).toBe(
      '加單 35樽（65→100）（味道確認桂花）',
    );
    expect(presentQuantityChange('加單 10樽 190→200樽、冰糖 90→95、桂花 100→105').text).toBe(
      '加單 10樽（190→200）、冰糖 90→95、桂花 100→105',
    );
    expect(presentQuantityChange('減單12樽 192→180樽')).toEqual({
      tag: '改數量',
      text: '減單 12樽（192→180）',
      emphasize: true,
      hasOrderTotal: true,
    });
    const flavorScoped = presentQuantityChange(
      '加單 10樽 45ml 冰糖 160→170樽（45ml 桂花40／冰糖40／紅棗40，25ml 冰糖25／桂花25）',
    );
    expect(flavorScoped.hasOrderTotal).toBe(false);
    expect(flavorScoped.tag).toBe('加單');
    expect(flavorScoped.text.startsWith('加單 10樽、')).toBe(true);
    expect(flavorScoped.text).toContain('冰糖 160→170');
    expect(flavorScoped.text).not.toContain('（160→170）');
  });

  it('uses distinct colors for 新訂單, 加單, and 改地址', () => {
    expect(opsUpdateTagStyle('新訂單').color).toBe('#2E7D32');
    expect(opsUpdateTagStyle('加單').color).toBe('#c00');
    expect(opsUpdateTagStyle('改地址').color).toBe('#1565C0');
    expect(opsUpdateTagStyle('味道確認').color).toBe('#5E35B1');
    expect(opsUpdateTagStyle('地址更新').color).toBe('#283593');
    expect(opsUpdateTagStyle('入帳').color).toBe('#EF6C00');
    const colors = ['新訂單', '加單', '改地址', '地址更新', '改期', '要改單', '改數量', '味道確認', '入帳'].map(
      (tag) => opsUpdateTagStyle(tag).color,
    );
    expect(new Set(colors).size).toBe(colors.length);
    expect(formatGiftQuantityHeadline({ qty_osmanthus: '1' }, { qty_osmanthus: '1' })).toBe('');
  });
});

const ORDER_11986_ADDRESS = [
  '送貨日: 18/12/2026 4點前 收件人姓名: May 電話: 6922 2997 地址: 九龍塘根德道5號 My Garden',
  '【📩 即食燕窩回禮 Confirmation】',
  '📅 日期 The Big Day : 2026年12月18日 (Friday) Parco Chan & Charlene Chow (6713 2613)',
  '🎀 45ml 即食燕窩回禮 數量: 160樽 包裝: 金色蝴蝶結紗袋包裝 x 160',
  '味道: 紅棗 x 55, 桂花 x 55, 冰糖 x50',
  '💰 Special Price 專享優惠: 90天前 | 95 折 | 滿 $3,800 | 95 折 $6,498@$40.61/樽 (原價$45)',
  '扣減試飲: -$168 總額: $6,330',
  '收件人 & 送貨地址: 送貨日期: 18/12/2026 4點前 收件人姓名: May 電話: 6922 2997 地址: 九龍塘根德道5號 My Garden',
].join(' ');

describe('address-only updates and 味道確認', () => {
  it('shows only the street address for a confirmation dumped into 改地址', () => {
    const line = presentAddressUpdate(`地址改為：${ORDER_11986_ADDRESS}`);
    expect(line).toBe('改地址 九龍塘根德道5號 My Garden');
    expect(line).not.toMatch(/送貨日|May|6922|紅棗|Special|總額|Confirmation|160樽|味道確認/);

    const days = buildOpsFeed({
      giftRows: [
        {
          key: 'addr',
          source: 'gift',
          orderId: 11986,
          orderNumber: '11986',
          name: 'Parco Chan & Charlene Chow',
          date: '2026-12-07',
          tag: '改地址',
          headline: `地址改為：${ORDER_11986_ADDRESS}`,
          sourceUrl: 'https://app.clickup.com/t/11986',
          localUrl: '',
          tone: 'change',
          eventTime: '13:01',
        },
      ],
      reschedules: [],
      today: '2026-12-07',
      chip: 'gift',
    });
    expect(days[0].rows).toHaveLength(1);
    expect(days[0].rows[0].tags).toEqual(['改地址']);
    expect(days[0].rows[0].lines.map((row) => row.text)).toEqual(['改地址 九龍塘根德道5號 My Garden']);
  });

  it('stores a clean address headline and skips a sync that only pasted the same address', () => {
    const created = buildWeddingGiftUpdateEvents({
      inserted: false,
      previousAddress: '舊址',
      nextAddress: ORDER_11986_ADDRESS,
    });
    expect(created.map((event) => event.tag)).toEqual(['改地址']);
    expect(created[0].headline).toBe('改地址：舊址 → 九龍塘根德道5號 My Garden');
    expect(created[0].dedupeTag).toBe('改地址');
    expect(created[0].signature).toContain('Confirmation');
    expect(presentAddressUpdate(created[0].headline)).toBe('改地址 舊址 → 九龍塘根德道5號 My Garden');

    expect(
      buildWeddingGiftUpdateEvents({
        inserted: false,
        previousAddress: '九龍塘根德道5號 My Garden',
        nextAddress: ORDER_11986_ADDRESS,
      }),
    ).toEqual([]);
  });

  it('keeps a stated recipient change and drops a date that was only restated as unchanged', () => {
    const line = presentAddressUpdate(
      '地址改為：ClubONE 維港皇宴，九龍尖沙咀東麼地道68號帝國中心1樓；收件人改為 Joyce（場地負責人）；送貨日期維持 2026-12-05',
    );
    expect(line).toBe('改地址 ClubONE 維港皇宴，九龍尖沙咀東麼地道68號帝國中心1樓；收件人改為 Joyce（場地負責人）');
    expect(line).not.toContain('維持');
  });

  it('adds a 味道確認 tag beside 加單, and does not invent one from a flavor breakdown', () => {
    const days = buildOpsFeed({
      giftRows: [
        {
          key: 'qty',
          source: 'gift',
          orderId: 1,
          orderNumber: '12274',
          name: 'Ms Leung',
          date: '2026-12-04',
          tag: '改數量',
          headline: '加單 35樽 65→100樽（味道確認桂花）',
          sourceUrl: '',
          localUrl: '',
          tone: 'change',
          eventTime: '10:00',
        },
        {
          key: 'flavor-only',
          source: 'gift',
          orderId: 2,
          orderNumber: '12265',
          name: '李小姐',
          date: '2026-12-04',
          tag: '要改單',
          headline: '味道確認桂花×70／紅棗×30；數量仍 100',
          sourceUrl: '',
          localUrl: '',
          tone: 'plain',
          eventTime: '11:00',
        },
        {
          key: 'mixed',
          source: 'gift',
          orderId: 3,
          orderNumber: '12266',
          name: 'Wilson',
          date: '2026-12-04',
          tag: '要改單',
          headline:
            '味道確認桂花×78／紅棗×78；已記尾數／Full Paid；加收件人 Bella Cheung；確認送貨日 1/1/2027（舊 note 12-31，未自動對齊）',
          sourceUrl: '',
          localUrl: '',
          tone: 'plain',
          eventTime: '12:00',
        },
      ],
      reschedules: [],
      today: '2026-12-04',
      chip: 'gift',
    });
    const leung = days[0].rows.find((row) => row.orderLabel.includes('Ms Leung'));
    expect(leung?.tags).toEqual(['加單', '味道確認']);
    expect(leung?.lines.map((line) => line.text)).toEqual(['加單 35樽（65→100）', '味道確認桂花']);
    expect(leung?.lines[0].emphasize).toBe(true);
    expect(leung?.lines[1].emphasize).toBe(false);

    const li = days[0].rows.find((row) => row.orderLabel.includes('李小姐'));
    expect(li?.tags).toEqual(['味道確認']);
    expect(li?.lines.map((line) => line.text)).toEqual(['味道確認桂花×70／紅棗×30']);

    const wilson = days[0].rows.find((row) => row.orderLabel.includes('Wilson'));
    expect(wilson?.tags).toEqual(['味道確認', '入帳', '要改單']);
    expect(wilson?.lines.map((line) => line.text)).toEqual([
      '味道確認桂花×78／紅棗×78',
      '已記尾數／Full Paid',
      '加收件人 Bella Cheung；確認送貨日 1/1/2027（舊 note 12-31，未自動對齊）',
    ]);

    const addressOnly = presentAddressUpdate(`地址改為：${ORDER_11986_ADDRESS}`);
    expect(addressOnly).not.toContain('味道確認');
  });
});

describe('改地址 versus 地址更新', () => {
  it('labels a first fill 地址更新 and a later change 改地址 with old → new', () => {
    const filled = buildWeddingGiftUpdateEvents({
      inserted: false,
      previousAddress: '   ',
      nextAddress: '九龍塘根德道5號 My Garden',
    });
    expect(filled).toEqual([
      {
        tag: '地址更新',
        headline: '地址更新：九龍塘根德道5號 My Garden',
        signature: '九龍塘根德道5號 My Garden',
        dedupeTag: '改地址',
      },
    ]);

    const changed = buildWeddingGiftUpdateEvents({
      inserted: false,
      previousAddress: '九龍尖沙咀廣東道1號',
      nextAddress: '九龍塘根德道5號 My Garden',
    });
    expect(changed[0].tag).toBe('改地址');
    expect(changed[0].headline).toBe('改地址：九龍尖沙咀廣東道1號 → 九龍塘根德道5號 My Garden');

    const days = buildOpsFeed({
      giftRows: [
        {
          key: 'fill',
          source: 'gift',
          orderId: 1,
          orderNumber: '11986',
          name: 'Parco Chan & Charlene Chow',
          date: '2026-12-07',
          tag: '地址更新',
          headline: filled[0].headline,
          sourceUrl: '',
          localUrl: '',
          tone: 'plain',
          eventTime: '13:01',
        },
        {
          key: 'move',
          source: 'gift',
          orderId: 2,
          orderNumber: 'W-20',
          name: 'Lee',
          date: '2026-12-07',
          tag: '改地址',
          headline: changed[0].headline,
          sourceUrl: '',
          localUrl: '',
          tone: 'change',
          eventTime: '14:00',
        },
      ],
      reschedules: [],
      today: '2026-12-07',
      chip: 'gift',
    });
    const first = days[0].rows.find((row) => row.orderLabel.includes('Parco'));
    const moved = days[0].rows.find((row) => row.orderLabel.includes('Lee'));
    expect(first?.tags).toEqual(['地址更新']);
    expect(first?.lines.map((line) => line.text)).toEqual(['地址更新 九龍塘根德道5號 My Garden']);
    expect(moved?.tags).toEqual(['改地址']);
    expect(moved?.lines.map((line) => line.text)).toEqual([
      '改地址 九龍尖沙咀廣東道1號 → 九龍塘根德道5號 My Garden',
    ]);
  });

  it('does not invent an old address for a historical 地址改為 headline', () => {
    const view = classifyAddressUpdate('地址改為：九龍塘根德道5號 My Garden');
    expect(view.tag).toBe('改地址');
    expect(view.text).toBe('改地址 九龍塘根德道5號 My Garden');
    expect(view.text).not.toContain('→');
  });
});

describe('入帳 tag', () => {
  function changeRow(partial: { key: string; orderNumber: string; name: string; headline: string; time: string }) {
    return {
      key: partial.key,
      source: 'gift' as const,
      orderId: partial.key.length,
      orderNumber: partial.orderNumber,
      name: partial.name,
      date: '2026-12-04',
      tag: '要改單',
      headline: partial.headline,
      sourceUrl: '',
      localUrl: '',
      tone: 'plain' as const,
      eventTime: partial.time,
    };
  }

  it('tags recorded payments as 入帳 and leaves unpaid or other requests as 要改單', () => {
    const days = buildOpsFeed({
      giftRows: [
        changeRow({
          key: 'paid',
          orderNumber: '12390',
          name: 'Rita Leung',
          headline: '已記 Full Paid $6,220.50',
          time: '09:00',
        }),
        changeRow({
          key: 'balance',
          orderNumber: '9178',
          name: 'Edwin Lee',
          headline: '尾數／第二次付款 $1,865；數量仍 96樽',
          time: '10:00',
        }),
        changeRow({
          key: 'slip',
          orderNumber: '12391',
          name: 'Ivy Lai',
          headline: '付款圖「R7606289」；ClickUp Payment 欄仍空白',
          time: '11:00',
        }),
        changeRow({
          key: 'unpaid',
          orderNumber: '10282',
          name: '呂小姐',
          headline: '未比尾數；會場只支付半數',
          time: '12:00',
        }),
        changeRow({
          key: 'addon',
          orderNumber: '9831',
          name: 'Mary Lam',
          headline: '加單尾數 $2,440；加單 80樽（120→200）已於 11-13 報過，今次只係尾數',
          time: '13:00',
        }),
      ],
      reschedules: [],
      today: '2026-12-04',
      chip: 'gift',
    });
    const text = (name: string) => days[0].rows.find((row) => row.orderLabel.includes(name));
    expect(text('Rita')?.tags).toEqual(['入帳']);
    expect(text('Rita')?.lines.map((line) => line.text)).toEqual(['已記 Full Paid $6,220.50']);
    expect(text('Edwin')?.tags).toEqual(['入帳']);
    expect(text('Edwin')?.lines.map((line) => line.text)).toEqual(['尾數／第二次付款 $1,865']);
    expect(text('Ivy')?.tags).toEqual(['入帳', '要改單']);
    expect(text('Ivy')?.lines.map((line) => line.text)).toEqual([
      '付款圖「R7606289」',
      'ClickUp Payment 欄仍空白',
    ]);
    expect(text('呂小姐')?.tags).toEqual(['要改單']);
    expect(text('呂小姐')?.lines.map((line) => line.text)).toEqual(['未比尾數；會場只支付半數']);
    expect(text('Mary')?.tags).toEqual(['入帳']);
    expect(text('Mary')?.lines[0].text).toContain('加單尾數 $2,440');
    expect(text('Mary')?.lines[0].text).toContain('只係尾數');
  });
});

describe('ops tag filter', () => {
  const gift = (partial: Partial<OpsBoardRow> & Pick<OpsBoardRow, 'key' | 'tag' | 'headline' | 'orderNumber'>): OpsBoardRow => ({
    source: 'gift',
    orderId: partial.key.length,
    name: partial.orderNumber,
    date: '2026-12-07',
    sourceUrl: '',
    localUrl: '',
    tone: 'plain',
    ...partial,
  });

  const days = buildOpsFeed({
    giftRows: [
      gift({ key: 'new', tag: '新訂單', headline: '新回禮訂單', orderNumber: 'A', eventTime: '09:00' }),
      gift({
        key: 'pay',
        tag: '要改單',
        headline: '已記 Full Paid $100',
        orderNumber: 'B',
        orderId: 2,
        name: 'Paid Guest',
        eventTime: '11:00',
      }),
      gift({
        key: 'qty',
        tag: '改數量',
        headline: '加單 20樽（100→120）',
        orderNumber: 'B',
        orderId: 2,
        name: 'Paid Guest',
        eventTime: '10:00',
      }),
    ],
    reschedules: [
      {
        id: 1,
        orderNumber: 'C',
        customerName: 'Woo',
        fromDate: '2026-12-08',
        toDate: '2026-12-09',
        createdAt: '2026-12-07 12:00:00',
      },
    ],
    today: '2026-12-07',
    chip: 'all',
  });

  it('counts grouped rows and hides tags that are not in the feed', () => {
    const chips = opsFeedTagChips(days);
    expect(chips.find((chip) => chip.tag === '全部')?.count).toBe(3);
    expect(chips.find((chip) => chip.tag === '新訂單')?.count).toBe(1);
    expect(chips.find((chip) => chip.tag === '加單')?.count).toBe(1);
    expect(chips.find((chip) => chip.tag === '入帳')?.count).toBe(1);
    expect(chips.find((chip) => chip.tag === '改期')?.count).toBe(1);
    expect(chips.some((chip) => chip.tag === '改地址')).toBe(false);
    expect(chips.some((chip) => chip.tag === '規則')).toBe(false);
    const grouped = days[0].rows.find((row) => row.orderLabel.includes('Paid Guest'));
    expect(grouped?.tags).toEqual(['加單', '入帳']);
  });

  it('shows every row for 全部, and rows that match any selected tag', () => {
    expect(filterOpsFeedByTags(days, []).flatMap((day) => day.rows)).toHaveLength(3);
    expect(filterOpsFeedByTags(days, ['全部']).flatMap((day) => day.rows)).toHaveLength(3);
    const both = filterOpsFeedByTags(days, ['加單', '改期']).flatMap((day) => day.rows);
    expect(both.map((row) => row.orderLabel).sort()).toEqual(['#B Paid Guest', '#C Woo']);
    expect(filterOpsFeedByTags(days, ['新訂單']).flatMap((day) => day.rows)).toHaveLength(1);
    expect(toggleOpsTagFilter([], '加單')).toEqual(['加單']);
    expect(toggleOpsTagFilter(['加單'], '入帳')).toEqual(['加單', '入帳']);
    expect(toggleOpsTagFilter(['加單', '入帳'], '加單')).toEqual(['入帳']);
    expect(toggleOpsTagFilter(['加單', '入帳'], '全部')).toEqual([]);
    expect(parseOpsTagFilter('加單,入帳')).toEqual(['加單', '入帳']);
    expect(parseOpsTagFilter('全部')).toEqual([]);
    expect(formatOpsTagQuery(['加單', '入帳'])).toBe('加單,入帳');
    expect(formatOpsTagQuery([])).toBe('');
  });
});

describe('ops search and ship callouts', () => {
  const row = (
    partial: Partial<OpsBoardRow> & Pick<OpsBoardRow, 'key' | 'orderNumber' | 'name' | 'tag' | 'headline'>,
  ): OpsBoardRow => ({
    source: 'gift',
    orderId: 1,
    date: '2026-12-05',
    sourceUrl: '',
    localUrl: '',
    tone: 'plain',
    ...partial,
  });

  const days = buildOpsFeed({
    giftRows: [
      row({
        key: 'karma',
        orderId: 10558,
        orderNumber: '10558',
        name: 'KARMA NG',
        tag: '改數量',
        headline: '加單 80樽、冰糖 0→0、桂花 0→0、紅棗 0→80',
        shipDate: '2026-12-07',
        eventTime: '16:03',
      }),
      row({
        key: 'other',
        orderId: 2,
        orderNumber: '11986',
        name: 'Parco Chan',
        tag: '要改單',
        headline: '已記 Full Paid $100',
        shipDate: '2026-12-08',
      }),
      row({
        key: 'nodate',
        orderId: 3,
        orderNumber: '99999',
        name: 'No Date',
        tag: '新訂單',
        headline: '新回禮訂單 mentions 10558 in the note',
      }),
    ],
    reschedules: [],
    today: '2026-12-07',
    chip: 'all',
  });

  it('matches order number and guest name, not the update text, and ANDs with tags', () => {
    expect(days.flatMap((day) => day.rows).find((item) => item.orderLabel.includes('KARMA'))?.shipDate).toBe('2026-12-07');
    const byNumber = filterOpsFeed(days, { query: '10558', today: '2026-12-07' });
    const byHash = filterOpsFeed(days, { query: '#10558', today: '2026-12-07' });
    const byName = filterOpsFeed(days, { query: 'karma ng', today: '2026-12-07' });
    expect(byNumber.flatMap((day) => day.rows)).toHaveLength(1);
    expect(byHash.flatMap((day) => day.rows)).toHaveLength(1);
    expect(byName.flatMap((day) => day.rows)[0].orderLabel).toContain('KARMA NG');
    expect(filterOpsFeed(days, { query: '80樽', today: '2026-12-07' }).flatMap((day) => day.rows)).toHaveLength(0);
    expect(filterOpsFeed(days, { query: '', today: '2026-12-07' }).flatMap((day) => day.rows)).toHaveLength(3);
    const tagged = filterOpsFeed(days, { tags: ['入帳'], query: 'karma', today: '2026-12-07' });
    expect(tagged.flatMap((day) => day.rows)).toHaveLength(0);
    const both = filterOpsFeed(days, { tags: ['加單'], query: '10558', today: '2026-12-07' });
    expect(both.flatMap((day) => day.rows)).toHaveLength(1);
  });

  it('marks today and tomorrow ship dates on the Hong Kong calendar, including midnight', () => {
    const justAfterMidnight = hkClock(new Date('2026-12-06T16:00:00.000Z'));
    const justBeforeMidnight = hkClock(new Date('2026-12-06T15:59:00.000Z'));
    expect(justAfterMidnight).toMatchObject({ ymd: '2026-12-07', hour: 0 });
    expect(justBeforeMidnight.ymd).toBe('2026-12-06');
    expect(opsShipWindow('2026-12-07', justAfterMidnight.ymd)).toBe('today');
    expect(opsShipWindow('2026-12-08', justAfterMidnight.ymd)).toBe('tomorrow');
    expect(opsShipWindow('2026-12-07', justBeforeMidnight.ymd)).toBe('tomorrow');
    expect(opsShipWindow('', justAfterMidnight.ymd)).toBe('');
    expect(opsShipWindow('2026-12-09', justAfterMidnight.ymd)).toBe('');

    expect(opsShipFocusCounts(days, '2026-12-07')).toEqual({ today: 1, tomorrow: 1 });
    const todayOnly = filterOpsFeed(days, { ship: ['today'], today: '2026-12-07' });
    expect(todayOnly.flatMap((day) => day.rows).map((item) => item.orderLabel)).toEqual(['#10558 KARMA NG']);
    const either = filterOpsFeed(days, { ship: ['today', 'tomorrow'], today: '2026-12-07' });
    expect(either.flatMap((day) => day.rows)).toHaveLength(2);
    const withTag = filterOpsFeed(days, { tags: ['入帳'], ship: ['tomorrow'], today: '2026-12-07' });
    expect(withTag.flatMap((day) => day.rows).map((item) => item.orderLabel)).toEqual(['#11986 Parco Chan']);
  });

  it('copies a looked-up target ship date onto the gift update row', () => {
    const page = buildOpsPageModel({
      wooOrders: [],
      giftRecent: [],
      events: [
        {
          id: 1,
          orderId: 10558,
          tag: '改數量',
          orderNumber: '10558',
          customerName: 'KARMA NG',
          eventDate: '2026-12-05',
          headline: '加單 80樽',
          sourceUrl: '',
        },
      ],
      today: '2026-12-07',
      hour: 16,
      month: { year: 2026, month: 12 },
      nestieeConfigured: false,
      clickupConfigured: true,
      orderShipDates: { 10558: '2026-12-07' },
    });
    expect(page.board.find((item) => item.orderNumber === '10558')?.shipDate).toBe('2026-12-07');
  });
});

describe('ops feed date filter', () => {
  const row = (partial: Partial<Parameters<typeof buildOpsFeed>[0]['giftRows'][number]>) => ({
    source: 'gift' as const,
    key: 'k1',
    orderId: 1,
    orderNumber: '100',
    name: 'Guest',
    tag: '新訂單',
    headline: '新回禮訂單',
    date: '2026-12-05',
    sourceUrl: '',
    localUrl: '',
    tone: 'plain' as const,
    ...partial,
  });

  const multiDayFeed = () =>
    buildOpsFeed({
      giftRows: [
        row({ key: 'd5', date: '2026-12-05', orderNumber: 'A' }),
        row({ key: 'd6', date: '2026-12-06', orderNumber: 'B', tag: '加單', headline: '加單 1樽' }),
        row({ key: 'd7', date: '2026-12-07', orderNumber: 'C' }),
      ],
      reschedules: [],
      today: '2026-12-07',
      chip: 'all',
    });

  it('filters a single day and an inclusive range on feed day headers', () => {
    const days = multiDayFeed();
    expect(filterOpsFeedByDate(days, { from: '2026-12-06', to: '2026-12-06' }).map((d) => d.date)).toEqual([
      '2026-12-06',
    ]);
    expect(filterOpsFeedByDate(days, { from: '2026-12-05', to: '2026-12-07' }).map((d) => d.date)).toEqual([
      '2026-12-07',
      '2026-12-06',
      '2026-12-05',
    ]);
    expect(filterOpsFeedByDate(days, { from: '2026-12-08', to: '2026-12-09' })).toEqual([]);
  });

  it('parses URL params, shortcuts, clearing, and swapped ranges', () => {
    expect(parseOpsDateFilter(null, null)).toBeNull();
    expect(parseOpsDateFilter('2026-12-05', null)).toEqual({ from: '2026-12-05', to: '2026-12-05' });
    expect(parseOpsDateFilter('2026-12-05', '2026-12-07')).toEqual({ from: '2026-12-05', to: '2026-12-07' });
    expect(parseOpsDateFilter('2026-12-07', '2026-12-05')).toEqual({ from: '2026-12-05', to: '2026-12-07' });
    expect(formatOpsDateFromQuery({ from: '2026-12-07', to: '2026-12-07' })).toBe('2026-12-07');
    expect(formatOpsDateToQuery({ from: '2026-12-07', to: '2026-12-07' })).toBe('');
    expect(formatOpsDateToQuery({ from: '2026-12-05', to: '2026-12-07' })).toBe('2026-12-07');
    expect(formatOpsDateFromQuery(null)).toBe('');
    expect(opsFeedDayInDateRange('2026-12-06', { from: '2026-12-05', to: '2026-12-07' })).toBe(true);
    expect(opsFeedDayInDateRange('2026-12-04', { from: '2026-12-05', to: '2026-12-07' })).toBe(false);
  });

  it('ANDs with tags, search, and ship; empty when nothing matches', () => {
    const days = multiDayFeed();
    const todayShortcut = filterOpsFeed(days, { date: { from: '2026-12-07', to: '2026-12-07' }, today: '2026-12-07' });
    expect(todayShortcut.flatMap((d) => d.rows).map((r) => r.orderLabel)).toEqual(['#C Guest']);
    const yesterday = filterOpsFeed(days, {
      date: { from: '2026-12-06', to: '2026-12-06' },
      today: '2026-12-07',
    });
    expect(yesterday.flatMap((d) => d.rows)).toHaveLength(1);
    const andTag = filterOpsFeed(days, {
      date: { from: '2026-12-05', to: '2026-12-07' },
      tags: ['加單'],
      today: '2026-12-07',
    });
    expect(andTag.flatMap((d) => d.rows).map((r) => r.orderLabel)).toEqual(['#B Guest']);
    const andSearch = filterOpsFeed(days, {
      date: { from: '2026-12-05', to: '2026-12-07' },
      query: 'B',
      today: '2026-12-07',
    });
    expect(andSearch.flatMap((d) => d.rows)).toHaveLength(1);
    const andShip = filterOpsFeed(days, {
      date: { from: '2026-12-05', to: '2026-12-07' },
      ship: ['today'],
      today: '2026-12-07',
    });
    expect(andShip.flatMap((d) => d.rows)).toHaveLength(0);
    expect(
      filterOpsFeed(days, { date: { from: '2026-12-01', to: '2026-12-02' }, today: '2026-12-07' }),
    ).toEqual([]);
  });

  it('uses Hong Kong calendar days at UTC midnight boundaries', () => {
    expect(hkYmdFromInstant('2026-12-06T15:59:00.000Z')).toBe('2026-12-06');
    expect(hkYmdFromInstant('2026-12-06T16:00:00.000Z')).toBe('2026-12-07');
    const days = buildOpsFeed({
      giftRows: [
        row({
          key: 'hk6',
          date: hkYmdFromInstant('2026-12-06T15:59:00.000Z'),
          orderNumber: 'HK6',
        }),
        row({
          key: 'hk7',
          date: hkYmdFromInstant('2026-12-06T16:00:00.000Z'),
          orderNumber: 'HK7',
        }),
      ],
      reschedules: [],
      today: '2026-12-07',
      chip: 'all',
    });
    expect(
      filterOpsFeed(days, { date: { from: '2026-12-07', to: '2026-12-07' }, today: '2026-12-07' }).flatMap((d) =>
        d.rows.map((r) => r.orderLabel),
      ),
    ).toEqual(['#HK7 Guest']);
  });
});

describe('route permission', () => {
  it('reuses the orders section so existing sessions can open the page', () => {
    expect(sectionForPagePath('/ops-updates')).toBe('orders');
    expect(sectionForApiPath('/api/orders/ops-updates')).toBe('orders');
    expect(sectionForApiPath('/api/orders/ops-updates/reschedule')).toBe('orders');
    expect(sectionForApiPath('/api/orders/ops-updates/sync')).toBe('orders');
  });
});
