/**
 * When /woo-ship pulls Nestiee from WooCommerce.
 *
 * Hong Kong is UTC+8 all year (no daylight saving). GitHub Actions and Railway
 * cron expressions are UTC, so each Hong Kong clock time is stored with the UTC
 * cron that fires it.
 */

export const WOO_SHIP_SYNC_TIMEZONE = 'Asia/Hong_Kong';

/** Hours to subtract from a Hong Kong clock time to get UTC. */
export const WOO_SHIP_SYNC_UTC_OFFSET_HOURS = 8;

export const WOO_SHIP_SYNC_SLOTS = [
  { hkt: '09:30', utc: '01:30', cron: '30 1 * * *' },
  { hkt: '15:00', utc: '07:00', cron: '0 7 * * *' },
  { hkt: '17:15', utc: '09:15', cron: '15 9 * * *' },
] as const;

/** Session button on /woo-ship. Nestiee WooCommerce only. */
export const WOO_SHIP_SYNC_API = '/api/orders/woo-ship/sync';

/** Bearer CRON_SECRET. Same Nestiee pull as the button, for every hub owner. */
export const WOO_SHIP_CRON_API = '/api/cron/woo-ship';

export function wooShipSyncUtcHour(hktHour: number): number {
  return (hktHour - WOO_SHIP_SYNC_UTC_OFFSET_HOURS + 24) % 24;
}
