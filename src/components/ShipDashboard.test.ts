import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WooShipTable } from './ShipDashboard';
import { WOO_PROCESSING_BADGE_STYLE, type ShipChange, type WooShipDay } from '@/lib/ship-dashboards';

const day: WooShipDay = {
  date: '2026-12-17',
  heading: '12月17日（2單）',
  rows: [
    {
      orderId: 1096,
      orderNumber: '12455',
      name: 'vian Ching',
      status: 'processing',
      statusLabel: '處理中',
      shipDate: '2026-12-17',
      receiptDate: '2026-12-18',
      address: '九龍',
      localUrl: '/orders/1096',
      sourceUrl: '',
    },
    {
      orderId: 1100,
      orderNumber: '12460',
      name: 'Other Guest',
      status: 'processing',
      statusLabel: '處理中',
      shipDate: '2026-12-17',
      receiptDate: '2026-12-18',
      address: '新界',
      localUrl: '/orders/1100',
      sourceUrl: '',
    },
  ],
};

function change(partial: Partial<ShipChange> & Pick<ShipChange, 'id'>): ShipChange {
  return {
    eventDate: '2026-12-14',
    kind: 'address',
    tag: '改地址',
    orderNumber: '12460',
    customerName: 'Other Guest',
    headline: '改地址：舊 → 新',
    orderId: 1100,
    localUrl: '/orders/1100',
    ...partial,
  };
}

describe('WooShipTable receipt-date mark', () => {
  it('marks only the order that has a 改收貨日期 change', () => {
    const html = renderToStaticMarkup(
      createElement(WooShipTable, {
        days: [day],
        undated: [],
        changes: [
          change({
            id: 'woo-9',
            kind: 'delivery_date',
            tag: '改收貨日期',
            orderId: 1096,
            orderNumber: '12455',
            customerName: 'vian Ching',
            headline: '改收貨日期：2026-12-21 → 2026-12-18',
          }),
          change({ id: 'woo-addr', orderId: 1100 }),
          change({
            id: 'reschedule-1',
            kind: 'ship_date',
            tag: '改期',
            orderId: 1100,
            headline: '改期 2026-12-20 → 2026-12-18',
          }),
        ],
      }),
    );

    expect(html).toContain('data-receipt-date-change="woo-9"');
    expect(html).toContain('bg-red-50');
    expect(html).toContain(`background-color:${WOO_PROCESSING_BADGE_STYLE.backgroundColor}`);
    expect(html).toContain(`color:${WOO_PROCESSING_BADGE_STYLE.color}`);
    expect(html).toContain('Woo後台');
    expect(html).toContain('改收貨日期');
    expect(html).toContain('color:#c00');
    expect(html).toContain('line-through');
    expect(html).toContain('12月21日 (一)');
    expect(html).toContain('12月18日 (五)');
    expect(html).toContain('12月17日 (四)');
    expect(html.match(/data-receipt-date-change="/g)).toHaveLength(1);
    expect(html).toContain('Other Guest');
    expect(html).not.toContain('改地址：舊 → 新');
    expect(html).not.toContain('改期');
  });
});
