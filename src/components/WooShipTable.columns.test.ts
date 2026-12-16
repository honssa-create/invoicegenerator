import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { WooShipTable } from './ShipDashboard';
import { WOO_PROCESSING_BADGE_STYLE, type WooShipDay } from '@/lib/ship-dashboards';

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
  it('shows 處理中 in WooCommerce processing green and a Woo admin link on the right', () => {
    const html = renderToStaticMarkup(createElement(WooShipTable, { days: [day], undated: [] }));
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
  });
});
