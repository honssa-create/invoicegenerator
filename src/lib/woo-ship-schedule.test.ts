import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';
import { wooOrderAdminUrl } from './ops-updates';
import { sectionForApiPath } from './permissions';
import { WOO_PROCESSING_BADGE_STYLE, buildWooShipDays } from './ship-dashboards';
import {
  WOO_SHIP_CRON_API,
  WOO_SHIP_SYNC_API,
  WOO_SHIP_SYNC_SLOTS,
  WOO_SHIP_SYNC_TIMEZONE,
  wooShipSyncUtcHour,
} from './woo-ship-schedule';

describe('woo-ship sync schedule', () => {
  it('fires at 09:30, 15:00, and 17:15 Hong Kong time, expressed in UTC', () => {
    expect(WOO_SHIP_SYNC_TIMEZONE).toBe('Asia/Hong_Kong');
    expect(WOO_SHIP_SYNC_SLOTS.map((slot) => slot.hkt)).toEqual(['09:30', '15:00', '17:15']);
    for (const slot of WOO_SHIP_SYNC_SLOTS) {
      const [hktHour, hktMinute] = slot.hkt.split(':').map(Number);
      const [utcHour, utcMinute] = slot.utc.split(':').map(Number);
      expect(wooShipSyncUtcHour(hktHour)).toBe(utcHour);
      expect(utcMinute).toBe(hktMinute);
      expect(slot.cron).toBe(`${utcMinute} ${utcHour} * * *`);
    }

    const workflow = readFileSync(
      path.resolve(__dirname, '../../.github/workflows/woo-ship-cron.yml'),
      'utf8',
    );
    for (const slot of WOO_SHIP_SYNC_SLOTS) {
      expect(workflow).toContain(`cron: '${slot.cron}'`);
    }
    expect(workflow).toContain(WOO_SHIP_CRON_API);
    expect(workflow).toContain('Asia/Hong_Kong');
  });

  it('points the page button at the Nestiee WooCommerce sync', () => {
    expect(WOO_SHIP_SYNC_API).toBe('/api/orders/woo-ship/sync');
    expect(sectionForApiPath(WOO_SHIP_SYNC_API)).toBe('orders');
    expect(sectionForApiPath(WOO_SHIP_CRON_API)).toBeNull();
    const page = readFileSync(path.resolve(__dirname, '../app/woo-ship/page.tsx'), 'utf8');
    expect(page).toContain('WOO_SHIP_SYNC_API');
    expect(page).toContain('更新訂單狀態');
    expect(page).toContain('星期六、日、一收貨，寄出日期是前一個星期五');
    expect(page).toContain('星期二至五收貨，寄出日期是收貨日期減 1 日');
    expect(page).not.toContain('ops-updates/sync');
    expect(page).not.toContain('ClickUp');
  });
});

describe('woo-ship processing badge and admin link', () => {
  it('uses the WooCommerce processing green and keeps the admin edit URL', () => {
    expect(WOO_PROCESSING_BADGE_STYLE).toEqual({
      backgroundColor: '#c6e1c6',
      color: '#5b841b',
    });
    const admin = wooOrderAdminUrl('https://nestiee.com.hk', '12455');
    expect(admin).toBe('https://nestiee.com.hk/wp-admin/admin.php?page=wc-orders&action=edit&id=12455');

    const board = buildWooShipDays([
      {
        id: 9,
        orderNumber: '12455',
        name: '客人',
        status: 'processing',
        receiptDate: '2026-12-17',
        address: '九龍',
        sourceUrl: admin,
      },
    ]);
    expect(board.days[0].rows[0].sourceUrl).toBe(admin);
    expect(board.days[0].rows[0].statusLabel).toBe('處理中');
  });
});
