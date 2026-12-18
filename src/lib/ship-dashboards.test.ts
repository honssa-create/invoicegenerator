import { describe, expect, it } from 'vitest';
import { formatCalendarDayLabel, OPS_TARGET_SHIP_OFFSET_DAYS } from './ops-updates';
import { sectionForApiPath, sectionForPagePath } from './permissions';
import {
  WOO_CHANGE_PREVIEW_DAYS,
  WOO_SHIP_OFFSET_DAYS,
  buildWeddingShipBoard,
  buildWooShipChangeDrafts,
  buildWooShipDays,
  filterWooShipBoard,
  formatWooShipDayHeading,
  formatWooShipMonthDay,
  formatWooShipShownText,
  compareWeddingWithWoo,
  isWooProcessingStatus,
  latestReceiptDateChangesByOrder,
  partitionWooChanges,
  receiptDateChangeForRow,
  storedReceiptDate,
  visibleWooChanges,
  wooChangePreviewStart,
  wooShipDateFromReceipt,
  type ShipChange,
  type WeddingOrderSide,
  type WooShipOrderInput,
  type WooShipRow,
} from './ship-dashboards';

const TODAY = '2026-12-15';

function wooOrder(partial: Partial<WooShipOrderInput> & Pick<WooShipOrderInput, 'id'>): WooShipOrderInput {
  return {
    orderNumber: String(partial.id),
    name: '客人',
    status: 'processing',
    receiptDate: '2026-12-17',
    address: '九龍',
    ...partial,
  };
}

function change(partial: Partial<ShipChange> & Pick<ShipChange, 'id' | 'eventDate'>): ShipChange {
  return {
    kind: 'address',
    tag: '改地址',
    orderNumber: '100',
    customerName: '客人',
    headline: '改地址',
    orderId: 1,
    localUrl: '/orders/1',
    ...partial,
  };
}

function side(partial: Partial<WeddingOrderSide> & Pick<WeddingOrderSide, 'orderId'>): WeddingOrderSide {
  return {
    orderNumber: '12327',
    name: 'May',
    status: '已跟客人確認基本資料',
    receiptDate: '2026-12-17',
    address: '九龍塘根德道5號',
    phone: '6123 4567',
    orderType: '燕窩回禮燉製',
    ...partial,
  };
}

describe('Woo ship weekday labels', () => {
  it('writes the Hong Kong weekday beside each displayed date', () => {
    expect(formatWooShipMonthDay('2026-12-18')).toBe('12月18日 (五)');
    expect(formatWooShipMonthDay('2026-12-19')).toBe('12月19日 (六)');
    expect(formatWooShipMonthDay('2026-12-20')).toBe('12月20日 (日)');
    expect(formatWooShipMonthDay('2026-12-21')).toBe('12月21日 (一)');
    expect(formatWooShipMonthDay('2026-12-22')).toBe('12月22日 (二)');
    expect(formatWooShipDayHeading('2026-12-18', 3)).toBe('12月18日 (五)（3單）');
    expect(formatWooShipMonthDay('')).toBe('');
    expect(formatWooShipMonthDay('not-a-date')).toBe('');
    expect(formatWooShipShownText('改收貨日期：2026-12-21 → 2026-12-18')).toBe(
      '改收貨日期：12月21日 (一) → 12月18日 (五)',
    );
    expect(formatWooShipShownText('改期 2026-12-20 → 2026-12-18')).toBe('改期 12月20日 (日) → 12月18日 (五)');
    expect(formatWooShipShownText('改地址：九龍')).toBe('改地址：九龍');
    expect(formatCalendarDayLabel('2026-12-18', 3)).toBe('12月18日（3單）');
  });
});

describe('Woo ship date column', () => {
  it('keeps the ops-updates offset at zero and subtracts one day for Tuesday–Friday receipts', () => {
    expect(OPS_TARGET_SHIP_OFFSET_DAYS).toBe(0);
    expect(WOO_SHIP_OFFSET_DAYS).toBe(1);
    expect(wooShipDateFromReceipt('2026-12-17')).toBe('2026-12-16');
    expect(wooShipDateFromReceipt('2026-12-01')).toBe('2026-11-30');
    expect(wooShipDateFromReceipt('2026-01-01')).toBe('2025-12-31');
    expect(wooShipDateFromReceipt('')).toBe('');
    expect(wooShipDateFromReceipt('not-a-date')).toBe('');
  });

  it('ships Saturday, Sunday, and Monday receipts on the Friday before', () => {
    expect(wooShipDateFromReceipt('2026-12-19')).toBe('2026-12-18');
    expect(wooShipDateFromReceipt('2026-12-20')).toBe('2026-12-18');
    expect(wooShipDateFromReceipt('2026-12-21')).toBe('2026-12-18');
    expect(wooShipDateFromReceipt('2026-03-02')).toBe('2026-02-27');
    expect(wooShipDateFromReceipt('2026-01-04')).toBe('2026-01-02');
  });

  it('keeps Tuesday and Friday receipts on the previous calendar day', () => {
    expect(wooShipDateFromReceipt('2026-12-22')).toBe('2026-12-21');
    expect(wooShipDateFromReceipt('2026-12-18')).toBe('2026-12-17');
  });

  it('groups Saturday, Sunday, and Monday receipts into one Friday ship day', () => {
    const board = buildWooShipDays([
      wooOrder({ id: 1, orderNumber: '19', receiptDate: '2026-12-19' }),
      wooOrder({ id: 2, orderNumber: '20', receiptDate: '2026-12-20' }),
      wooOrder({ id: 3, orderNumber: '21', receiptDate: '2026-12-21' }),
      wooOrder({ id: 4, orderNumber: '22', receiptDate: '2026-12-22' }),
    ]);
    expect(board.days.map((day) => day.date)).toEqual(['2026-12-18', '2026-12-21']);
    expect(board.days[0].heading).toBe('12月18日 (五)（3單）');
    expect(board.days[0].rows.map((row) => row.orderNumber)).toEqual(['19', '20', '21']);
    expect(board.days[0].rows.map((row) => row.shipDate)).toEqual(['2026-12-18', '2026-12-18', '2026-12-18']);
    expect(board.days[0].rows.map((row) => row.receiptDate)).toEqual(['2026-12-19', '2026-12-20', '2026-12-21']);
    expect(board.days[1].rows[0]).toMatchObject({
      orderNumber: '22',
      shipDate: '2026-12-21',
      receiptDate: '2026-12-22',
    });
  });

  it('reads the stored receipt date without shifting a timezone', () => {
    expect(storedReceiptDate({ due_date: '2026-12-16', client_delivery_date: '2026-12-17' }, null)).toBe('2026-12-16');
    expect(storedReceiptDate({ client_delivery_date: '2026-12-17' }, '2026-12-18')).toBe('2026-12-17');
    expect(wooShipDateFromReceipt(storedReceiptDate({ due_date: '2026-12-17' }, null))).toBe('2026-12-16');
  });
});

describe('Woo processing filter', () => {
  it('lists only processing orders and groups them by ship date', () => {
    const board = buildWooShipDays([
      wooOrder({ id: 1, orderNumber: '200', receiptDate: '2026-12-17', status: 'processing' }),
      wooOrder({ id: 2, orderNumber: '100', receiptDate: '2026-12-17', status: 'Processing' }),
      wooOrder({ id: 3, status: 'shipped', receiptDate: '2026-12-17' }),
      wooOrder({ id: 4, status: 'completed' }),
      wooOrder({ id: 5, status: 'on-hold' }),
      wooOrder({ id: 6, status: 'pending payment' }),
      wooOrder({ id: 7, status: '處理中' }),
      wooOrder({ id: 8, orderNumber: '300', receiptDate: '', status: 'processing' }),
      wooOrder({ id: 9, orderNumber: '50', receiptDate: '2026-12-16', status: 'processing' }),
    ]);

    expect(isWooProcessingStatus('processing')).toBe(true);
    expect(isWooProcessingStatus('處理中')).toBe(false);
    expect(board.days.map((day) => day.date)).toEqual(['2026-12-15', '2026-12-16']);
    expect(board.days[0].rows.map((row) => row.orderNumber)).toEqual(['50']);
    expect(board.days[0].rows[0]).toMatchObject({
      shipDate: '2026-12-15',
      receiptDate: '2026-12-16',
      statusLabel: '處理中',
    });
    expect(board.days[1].heading).toBe('12月16日 (三)（2單）');
    expect(board.days[1].rows.map((row) => row.orderNumber)).toEqual(['100', '200']);
    expect(board.undated.map((row) => row.orderNumber)).toEqual(['300']);
    expect(board.undated[0].shipDate).toBe('');
  });

  it('leaves wedding Woo statuses out of 未有收貨日期 and keeps a dated one on its ship day', () => {
    const undated = Array.from({ length: 9 }, (_, index) =>
      wooOrder({
        id: index + 1,
        orderNumber: String(100 + index),
        receiptDate: '',
        wooStatus: index < 3 ? 'wedding-confirmed' : 'processing',
      }),
    );
    undated[1] = wooOrder({ id: 2, orderNumber: '101', receiptDate: '', wooStatus: 'wc-wedding-confirmed' });
    undated[2] = wooOrder({
      id: 3,
      orderNumber: '102',
      receiptDate: '',
      status: 'processing',
      wooStatus: '燕窩回禮訂單 – 已確認',
    });
    const board = buildWooShipDays([
      ...undated,
      wooOrder({
        id: 20,
        orderNumber: '200',
        receiptDate: '2026-12-21',
        wooStatus: 'wedding-confirmed',
      }),
      wooOrder({ id: 21, orderNumber: '201', receiptDate: '', status: 'wedding-confirmed' }),
    ]);
    expect(board.undated.map((row) => row.orderNumber)).toEqual(['103', '104', '105', '106', '107', '108']);
    expect(board.undated).toHaveLength(6);
    expect(board.days.flatMap((day) => day.rows).map((row) => row.orderNumber)).toEqual(['200']);
    expect(board.days[0].rows[0].statusLabel).toBe('處理中');
  });
});

describe('Woo ship date filter', () => {
  const days = buildWooShipDays([
    wooOrder({ id: 1, orderNumber: '1', receiptDate: '2026-12-01' }),
    wooOrder({ id: 2, orderNumber: '2', receiptDate: '2026-12-02' }),
    wooOrder({ id: 3, orderNumber: '3', receiptDate: '2026-12-21' }),
    wooOrder({ id: 4, orderNumber: '4', receiptDate: '' }),
  ]);

  it('filters by 寄出日期 for one Hong Kong day or a from-to range, and clears', () => {
    const oneDay = filterWooShipBoard(days.days, days.undated, {
      field: 'ship',
      from: '2026-11-30',
      to: '2026-11-30',
    });
    expect(oneDay.days.map((day) => day.date)).toEqual(['2026-11-30']);
    expect(oneDay.days[0].rows.map((row) => row.orderNumber)).toEqual(['1']);
    expect(oneDay.days[0].heading).toBe('11月30日 (一)（1單）');
    expect(oneDay.undated).toEqual([]);

    const range = filterWooShipBoard(days.days, days.undated, {
      field: 'ship',
      from: '2026-11-30',
      to: '2026-12-01',
    });
    expect(range.days.map((day) => day.date)).toEqual(['2026-11-30', '2026-12-01']);
    expect(range.undated).toEqual([]);

    const cleared = filterWooShipBoard(days.days, days.undated, null);
    expect(cleared.undated.map((row) => row.orderNumber)).toEqual(['4']);
    expect(cleared.days).toHaveLength(3);
  });

  it('can filter the same rows by 收貨日期', () => {
    const receipt = filterWooShipBoard(days.days, days.undated, {
      field: 'receipt',
      from: '2026-12-21',
      to: '',
    });
    expect(receipt.days.flatMap((day) => day.rows).map((row) => row.orderNumber)).toEqual(['3']);
    expect(receipt.undated).toEqual([]);
  });
});

describe('Woo change preview', () => {
  const changes = [
    change({ id: 'today', eventDate: '2026-12-15', headline: '今日改地址' }),
    change({ id: 'y', eventDate: '2026-12-14', kind: 'delivery_date', tag: '改收貨日期', headline: '改收貨日期' }),
    change({ id: 'two', eventDate: '2026-12-13', headline: '兩日前' }),
    change({ id: 'three', eventDate: '2026-12-12', headline: '三日前' }),
    change({ id: 'old', eventDate: '2026-11-01', headline: '更早' }),
  ];

  it('keeps the last 3 days collapsed until expand, then offers earlier changes', () => {
    expect(WOO_CHANGE_PREVIEW_DAYS).toBe(3);
    expect(wooChangePreviewStart(TODAY)).toBe('2026-12-13');

    const collapsed = visibleWooChanges(changes, TODAY, { expanded: false, showOlder: false });
    expect(collapsed.visible).toEqual([]);
    expect(collapsed.recent.map((row) => row.id)).toEqual(['today', 'y', 'two']);
    expect(collapsed.older.map((row) => row.id)).toEqual(['three', 'old']);

    const expanded = visibleWooChanges(changes, TODAY, { expanded: true, showOlder: false });
    expect(expanded.visible.map((row) => row.id)).toEqual(['today', 'y', 'two']);
    expect(expanded.visible.map((row) => row.eventDate)).toEqual(['2026-12-15', '2026-12-14', '2026-12-13']);

    const more = visibleWooChanges(changes, TODAY, { expanded: true, showOlder: true });
    expect(more.visible.map((row) => row.id)).toEqual(['today', 'y', 'two', 'three', 'old']);
  });

  it('drafts address and receipt-date changes and ignores an unchanged sync', () => {
    expect(
      buildWooShipChangeDrafts({
        previousAddress: '九龍 舊址',
        nextAddress: '九龍  舊址',
        previousReceiptDate: '2026-12-17',
        nextReceiptDate: '2026-12-17',
      }),
    ).toEqual([]);

    expect(
      buildWooShipChangeDrafts({
        previousAddress: '九龍舊址',
        nextAddress: '九龍新址',
        previousReceiptDate: '2026-12-16',
        nextReceiptDate: '2026-12-17',
      }),
    ).toEqual([
      {
        tag: '改地址',
        headline: '改地址：九龍舊址 → 九龍新址',
        signature: 'addr:九龍新址',
      },
      {
        tag: '改收貨日期',
        headline: '改收貨日期：2026-12-16 → 2026-12-17',
        signature: 'date:2026-12-17',
      },
    ]);
  });

  it('puts a change from exactly three days ago outside the preview window', () => {
    const parts = partitionWooChanges(
      [change({ id: 'edge', eventDate: '2026-12-12' }), change({ id: 'in', eventDate: '2026-12-13' })],
      TODAY,
    );
    expect(parts.recent.map((row) => row.id)).toEqual(['in']);
    expect(parts.older.map((row) => row.id)).toEqual(['edge']);
  });
});

describe('wedding ClickUp vs WooCommerce mismatches', () => {
  it('marks a stored date difference, including the UTC-stored ClickUp example', () => {
    const clickup = side({
      orderId: 1,
      orderNumber: '12327',
      receiptDate: '2026-12-16',
      address: '九龍塘根德道5號',
    });
    const woo = side({
      orderId: 2,
      orderNumber: '#12327',
      status: 'processing',
      receiptDate: '2026-12-17',
      address: '九龍塘根德道5號',
      orderType: 'Nestiee 燕窩訂單',
    });
    const mismatches = compareWeddingWithWoo(clickup, [woo]);
    expect(mismatches).toEqual([
      {
        code: 'receipt_date',
        reason: '收貨日期不符：ClickUp 2026-12-16，WooCommerce 2026-12-17',
      },
    ]);
  });

  it('does not invent a mismatch when both stored dates are the same UTC day', () => {
    const clickup = side({ orderId: 1, receiptDate: '2026-12-16', address: '九龍 塘' });
    const woo = side({ orderId: 2, status: 'processing', receiptDate: '2026-12-16', address: '九龍  塘' });
    expect(compareWeddingWithWoo(clickup, [woo])).toEqual([]);
  });

  it('marks a missing Woo order, an address difference, and a phone difference', () => {
    expect(compareWeddingWithWoo(side({ orderId: 1, orderNumber: '' }), [])).toEqual([
      { code: 'missing_order_number', reason: 'ClickUp 沒有 Order #，無法對照 WooCommerce' },
    ]);
    expect(compareWeddingWithWoo(side({ orderId: 1, orderNumber: '12327' }), [])).toEqual([
      { code: 'missing_woo', reason: 'WooCommerce 沒有單號 #12327' },
    ]);
    const reasons = compareWeddingWithWoo(side({ orderId: 1, address: '中環', phone: '61234567' }), [
      side({ orderId: 9, status: 'processing', address: '尖沙咀', phone: '6999 0000' }),
    ]);
    expect(reasons.map((row) => row.code)).toEqual(['address', 'phone']);
  });

  it('lists unshipped wedding orders by receipt date and flags 資料不符', () => {
    const board = buildWeddingShipBoard(
      [
        side({ orderId: 1, orderNumber: '12327', receiptDate: '2026-12-17', status: '包裝完成 (WINNIE - 2星期前)' }),
        side({
          orderId: 2,
          orderNumber: '12000',
          receiptDate: '2026-12-16',
          address: '舊址',
          status: '已封箱待寄出',
        }),
        side({ orderId: 3, orderNumber: '999', receiptDate: '', status: 'OPEN' }),
        side({ orderId: 4, orderNumber: '1', receiptDate: '2026-12-10', status: '已交給司機/寄出' }),
        side({ orderId: 5, orderNumber: '2', orderType: 'Nestiee 燕窩訂單', status: 'processing' }),
      ],
      [
        side({
          orderId: 90,
          orderNumber: '12327',
          status: 'processing',
          receiptDate: '2026-12-17',
          orderType: 'Nestiee 燕窩訂單',
        }),
        side({
          orderId: 91,
          orderNumber: '12000',
          status: 'processing',
          receiptDate: '2026-12-16',
          address: '新址',
          orderType: 'Nestiee 燕窩訂單',
        }),
      ],
    );

    expect(board.days.map((day) => day.date)).toEqual(['2026-12-16', '2026-12-17']);
    expect(board.days[0].rows[0].consistent).toBe(false);
    expect(board.days[0].rows[0].mismatches.map((row) => row.code)).toEqual(['address']);
    expect(board.days[1].rows[0].consistent).toBe(true);
    expect(board.days[1].heading).toBe('12月17日（1單）');
    expect(board.undated.map((row) => row.orderNumber)).toEqual(['999']);
    expect(board.undated[0].mismatches[0].code).toBe('missing_woo');
    expect(board.mismatchCount).toBe(2);
    expect(board.days.flatMap((day) => day.rows).map((row) => row.orderId)).not.toContain(4);
  });
});

function shipRow(partial: Partial<WooShipRow> & Pick<WooShipRow, 'orderId'>): WooShipRow {
  return {
    orderNumber: String(partial.orderId),
    name: '客人',
    status: 'processing',
    statusLabel: '處理中',
    shipDate: '2026-12-17',
    receiptDate: '2026-12-18',
    address: '',
    localUrl: `/orders/${partial.orderId}`,
    sourceUrl: '',
    ...partial,
  };
}

describe('待寄出 receipt-date row mark', () => {
  it('keeps the ship offsets and maps a 改收貨日期 headline onto its order', () => {
    expect(OPS_TARGET_SHIP_OFFSET_DAYS).toBe(0);
    expect(WOO_SHIP_OFFSET_DAYS).toBe(1);

    const index = latestReceiptDateChangesByOrder([
      change({
        id: 'woo-9',
        eventDate: '2026-12-14',
        kind: 'delivery_date',
        tag: '改收貨日期',
        orderId: 1096,
        orderNumber: '12455',
        headline: '改收貨日期：2026-12-21 → 2026-12-18',
      }),
    ]);
    expect(receiptDateChangeForRow(shipRow({ orderId: 1096, orderNumber: '12455' }), index)).toEqual({
      changeId: 'woo-9',
      eventDate: '2026-12-14',
      fromDate: '2026-12-21',
      toDate: '2026-12-18',
    });
  });

  it('keeps the newest receipt-date change when one order has two', () => {
    const index = latestReceiptDateChangesByOrder([
      change({
        id: 'woo-2',
        eventDate: '2026-12-14',
        kind: 'delivery_date',
        tag: '改收貨日期',
        orderId: 1096,
        headline: '改收貨日期：2026-12-21 → 2026-12-18',
      }),
      change({
        id: 'woo-10',
        eventDate: '2026-12-15',
        kind: 'delivery_date',
        tag: '改收貨日期',
        orderId: 1096,
        headline: '改收貨日期：2026-12-18 → 2026-12-19',
      }),
      change({
        id: 'woo-3',
        eventDate: '2026-12-15',
        kind: 'delivery_date',
        tag: '改收貨日期',
        orderId: 50,
        headline: '改收貨日期：2026-12-01 → 2026-12-02',
      }),
      change({
        id: 'woo-4',
        eventDate: '2026-12-15',
        kind: 'delivery_date',
        tag: '改收貨日期',
        orderId: 50,
        headline: '改收貨日期：2026-12-02 → 2026-12-03',
      }),
    ]);
    expect(receiptDateChangeForRow(shipRow({ orderId: 1096 }), index)?.toDate).toBe('2026-12-19');
    expect(receiptDateChangeForRow(shipRow({ orderId: 1096 }), index)?.changeId).toBe('woo-10');
    expect(receiptDateChangeForRow(shipRow({ orderId: 50 }), index)?.changeId).toBe('woo-4');
  });

  it('ignores staff 改期 and address-only changes', () => {
    const index = latestReceiptDateChangesByOrder([
      change({
        id: 'reschedule-1',
        eventDate: '2026-12-14',
        kind: 'ship_date',
        tag: '改期',
        orderId: 1096,
        headline: '改期 2026-12-21 → 2026-12-18',
      }),
      change({
        id: 'woo-addr',
        eventDate: '2026-12-15',
        kind: 'address',
        tag: '改地址',
        orderId: 1096,
        headline: '改地址：舊址 → 新址',
      }),
      change({
        id: 'woo-fill',
        eventDate: '2026-12-15',
        kind: 'address',
        tag: '地址更新',
        orderId: 8,
        headline: '地址更新：新址',
      }),
    ]);
    expect(receiptDateChangeForRow(shipRow({ orderId: 1096 }), index)).toBeNull();
    expect(receiptDateChangeForRow(shipRow({ orderId: 8 }), index)).toBeNull();
    expect(index.byOrderId.size).toBe(0);
    expect(index.byOrderNumber.size).toBe(0);
  });

  it('matches a receipt-date row that has no order id by order number', () => {
    const index = latestReceiptDateChangesByOrder([
      change({
        id: 'woo-1',
        eventDate: '2026-12-14',
        kind: 'delivery_date',
        tag: '改收貨日期',
        orderId: null,
        orderNumber: '#12455',
        headline: '改收貨日期：空白 → 2026-12-18',
      }),
    ]);
    expect(receiptDateChangeForRow(shipRow({ orderId: 1096, orderNumber: '12455' }), index)).toMatchObject({
      fromDate: '',
      toDate: '2026-12-18',
    });
    expect(receiptDateChangeForRow(shipRow({ orderId: 1, orderNumber: '999' }), index)).toBeNull();
  });

  it('still marks a row when the change is older than the 3-day preview', () => {
    const old = change({
      id: 'woo-old',
      eventDate: '2026-11-01',
      kind: 'delivery_date',
      tag: '改收貨日期',
      orderId: 1096,
      headline: '改收貨日期：2026-12-21 → 2026-12-18',
    });
    const parts = partitionWooChanges([old], TODAY);
    expect(parts.recent).toEqual([]);
    expect(parts.older.map((row) => row.id)).toEqual(['woo-old']);
    expect(receiptDateChangeForRow(shipRow({ orderId: 1096 }), latestReceiptDateChangesByOrder([old]))?.eventDate).toBe(
      '2026-11-01',
    );
  });
});

describe('ship dashboard routes', () => {
  it('keeps the new pages on the orders permission and leaves /ops-updates in place', () => {
    expect(sectionForPagePath('/ops-updates')).toBe('orders');
    expect(sectionForPagePath('/woo-ship')).toBe('orders');
    expect(sectionForPagePath('/wedding-ship')).toBe('orders');
    expect(sectionForApiPath('/api/orders/woo-ship')).toBe('orders');
    expect(sectionForApiPath('/api/orders/wedding-ship')).toBe('orders');
  });
});
