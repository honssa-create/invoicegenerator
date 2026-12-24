import { describe, expect, it } from 'vitest';
import { NAV_ITEMS } from '@/components/nav-items';
import { NAV, TITLE } from '@/lib/ui-labels';
import { PERMISSION_SECTIONS, sectionForApiPath, sectionForPagePath } from '@/lib/permissions';

describe('sidebar order around wedding ship', () => {
  it('places Stock Planning, Kitchen Prep, Stocks, then 燉製排程 under 回禮訂單出貨', () => {
    const hrefs = NAV_ITEMS.map((item) => item.href);
    const weddingShip = hrefs.indexOf('/wedding-ship');
    expect(weddingShip).toBeGreaterThanOrEqual(0);
    expect(hrefs.slice(weddingShip, weddingShip + 5)).toEqual([
      '/wedding-ship',
      '/kitchen',
      '/kitchen-prep',
      '/stocks',
      '/part-time-schedule',
    ]);
    expect(hrefs.filter((href) => href === '/kitchen')).toHaveLength(1);
    expect(hrefs.filter((href) => href === '/kitchen-prep')).toHaveLength(1);
    expect(hrefs.filter((href) => href === '/stocks')).toHaveLength(1);
    expect(hrefs.filter((href) => href === '/part-time-schedule')).toHaveLength(1);
  });

  it('keeps Stock Planning and Kitchen Prep labels, routes, and section permissions', () => {
    const kitchen = NAV_ITEMS.find((item) => item.href === '/kitchen');
    const kitchenPrep = NAV_ITEMS.find((item) => item.href === '/kitchen-prep');
    expect(kitchen?.label).toBe(NAV.kitchen);
    expect(kitchenPrep?.label).toBe(NAV.kitchenPrep);
    expect(NAV.kitchen).toBe('Stock Planning 備貨預算');
    expect(NAV.kitchenPrep).toBe('Kitchen Prep 廚房備料');
    expect(kitchen?.section).toBe('kitchen');
    expect(kitchenPrep?.section).toBe('kitchen_prep');
    expect(sectionForPagePath('/kitchen')).toBe('kitchen');
    expect(sectionForApiPath('/api/kitchen')).toBe('kitchen');
    expect(sectionForPagePath('/kitchen-prep')).toBe('kitchen_prep');
    expect(sectionForApiPath('/api/kitchen-prep')).toBe('kitchen_prep');
  });

  it('renames the schedule section without renaming 兼職出勤', () => {
    const schedule = NAV_ITEMS.find((item) => item.href === '/part-time-schedule');
    const attendance = NAV_ITEMS.find((item) => item.href === '/part-time');
    expect(schedule?.label).toBe('燉製排程');
    expect(NAV.partTimeSchedule).toBe('燉製排程');
    expect(TITLE.partTimeSchedule).toBe('燉製排程');
    expect(attendance?.label).toBe(NAV.partTime);
    expect(NAV.partTime).toContain('兼職出勤');
    expect(TITLE.partTime).toContain('兼職出勤');
  });

  it('keeps the existing schedule and stocks routes and permissions', () => {
    expect(sectionForPagePath('/part-time-schedule')).toBe('part_time_schedule');
    expect(sectionForApiPath('/api/part-time-schedule')).toBe('part_time_schedule');
    expect(sectionForPagePath('/stocks')).toBe('stocks');
    expect(sectionForApiPath('/api/stocks')).toBe('stocks');
    expect(sectionForPagePath('/part-time')).toBe('part_time');
    expect(PERMISSION_SECTIONS.find((s) => s.key === 'part_time_schedule')?.label).toBe('燉製排程');
    expect(PERMISSION_SECTIONS.find((s) => s.key === 'part_time')?.label).toContain('兼職出勤');
  });
});
