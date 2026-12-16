import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WooShipTable } from './ShipDashboard';
import { WOO_PROCESSING_BADGE_STYLE, type ShipChange, type WooShipDay } from '@/lib/ship-dashboards';

const ADMIN = 'https://nestiee.com.hk/wp-admin/admin.php?page=wc-orders&action=edit&id=12455';

const day: WooShipDay = {
  date: '2026-12-16',
  heading: '12月16日（1單）',
  rows: [
    {
      orderId: 9,
      orderNumber: '12455',
      name: '陳小姐',
      status: 'processing',
      statusLabel: '處理中',
      shipDate: '2026-12-16',
      receiptDate: '2026-12-17',
      address: '九龍塘',
      localUrl: '/orders/9',
      sourceUrl: ADMIN,
    },
  ],
};

describe('WooShipTable columns', () => {
  it('shows 處理中 in WooCommerce processing green, a Woo admin link, and a receipt-date mark', () => {
    const change: ShipChange = {
      id: 'woo-9',
      eventDate: '2026-12-14',
      kind: 'delivery_date',
      tag: '改收貨日期',
      orderNumber: '12455',
      customerName: '陳小姐',
      headline: '改收貨日期：2026-12-21 → 2026-12-17',
      orderId: 9,
      localUrl: '/orders/9',
    };
    const html = renderToStaticMarkup(createElement(WooShipTable, { days: [day], undated: [], changes: [change] }));
    const headers = [...html.matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((match) => match[1]);
    expect(headers.at(-1)).toBe('Woo後台');
    expect(html).toContain('處理中');
    expect(html).toContain(`background-color:${WOO_PROCESSING_BADGE_STYLE.backgroundColor}`);
    expect(html).toContain(`color:${WOO_PROCESSING_BADGE_STYLE.color}`);
    expect(html).not.toContain('#FEF3C7');
    expect(html).not.toContain('#B45309');
    expect(html).toContain(`href="${ADMIN.replace(/&/g, '&amp;')}"`);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('開啟');
    expect(html).toContain('在 Woo 後台開啟 #12455');
    expect(html.indexOf('送貨地址')).toBeLessThan(html.indexOf('Woo後台'));
    expect(html).toContain('data-receipt-date-change="woo-9"');
    expect(html).toContain('bg-red-50');
    expect(html).toContain('改收貨日期');
    expect(html).toContain('line-through');
    expect(html).toContain('12月21日');
  });
});
