import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WooShipTable } from './ShipDashboard';
import { WOO_PROCESSING_BADGE_STYLE, type ShipChange, type WooShipDay, type WooShipRow } from '@/lib/ship-dashboards';

const ADMIN = 'https://nestiee.com.hk/wp-admin/admin.php?page=wc-orders&action=edit&id=12455';

const day: WooShipDay = {
  date: '2026-12-16',
  heading: '12月16日 (三)（1單）',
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

  it('uses one table so a one-order day shares column positions with a larger day', () => {
    const single: WooShipDay = {
      date: '2026-12-21',
      heading: '12月21日 (一)（1單）',
      rows: [
        {
          ...day.rows[0],
          orderId: 10,
          orderNumber: '12483',
          name: 'Hing Lam',
          shipDate: '2026-12-21',
          receiptDate: '2026-12-22',
          address: '新界屯門',
          localUrl: '/orders/10',
          sourceUrl: '',
        },
      ],
    };
    const undated: WooShipRow = {
      ...day.rows[0],
      orderId: 11,
      orderNumber: '900',
      name: '未有日期',
      shipDate: '',
      receiptDate: '',
      address: '',
      localUrl: '/orders/11',
      sourceUrl: '',
    };
    const html = renderToStaticMarkup(
      createElement(WooShipTable, { days: [day, single], undated: [undated], changes: [] }),
    );
    expect(html.match(/<table/g)).toHaveLength(1);
    expect(html.match(/<thead/g)).toHaveLength(1);
    expect(html.match(/<col /g)?.length).toBe(7);
    expect(html).toContain('data-woo-ship-table="aligned"');
    expect(html).toContain('table-fixed');
    expect(html).toContain('12月16日 (三)（1單）');
    expect(html).toContain('12月21日 (一)（1單）');
    expect(html).toContain('12月16日 (三)');
    expect(html).toContain('12月17日 (四)');
    expect(html).toContain('12月21日 (一)');
    expect(html).toContain('12月22日 (二)');
    expect(html).toContain('未有收貨日期（1單）');
    expect(html).toContain('data-ship-section="2026-12-16"');
    expect(html).toContain('data-ship-section="2026-12-21"');
    expect(html).toContain('data-ship-section="undated"');
    expect(html).toContain('woo-ship-admin-col');
    expect(html).toContain('處理中');
  });
});
