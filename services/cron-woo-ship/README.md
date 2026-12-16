# cron-woo-ship

Pulls Nestiee orders from WooCommerce into InvoiceFlow so `/woo-ship` shows the latest processing orders.

## Endpoint

`GET /api/cron/woo-ship` with `Authorization: Bearer $CRON_SECRET`

Nestiee only. The same incremental WooCommerce pull as the **更新訂單狀態** button (`syncWooStore`: recently modified orders, plus Nestiee orders created in the recent window). ClickUp is not imported.

## Schedule

Timezone: **Asia/Hong_Kong** (UTC+8, no daylight saving).

| Hong Kong | UTC | Cron (UTC) |
|-----------|-----|------------|
| 09:30 | 01:30 | `30 1 * * *` |
| 15:00 | 07:00 | `0 7 * * *` |
| 17:15 | 09:15 | `15 9 * * *` |

GitHub Actions [`.github/workflows/woo-ship-cron.yml`](../../.github/workflows/woo-ship-cron.yml) runs all three after this lands on `main`. It uses the existing `APP_URL` and `CRON_SECRET` Actions secrets. No Railway change is required for that.

## Railway (optional, not created by the app)

Railway allows one cron expression per service, and these three times do not fit in one expression (the minutes are 30, 0, and 15). To run them on Railway as well, add **three** cron services, each with:

1. Root Directory: `services/cron-woo-ship`
2. Variables: `CRON_SECRET` (same as the app) and `APP_URL` (for example `https://${{invoice-generator.RAILWAY_PUBLIC_DOMAIN}}`)
3. One of the UTC schedules above

The existing hub-sync cron (`*/15 * * * *` UTC) already pulls every Woo store, including Nestiee, when that Railway service is deployed. This job is the Nestiee-only pull at the three times above.
