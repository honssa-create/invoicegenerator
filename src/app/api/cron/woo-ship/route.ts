import { NextResponse } from 'next/server';
import { syncNestieeWooForCronOwners } from '@/lib/woo-ship-sync';

/**
 * Scheduled Nestiee WooCommerce pull for /woo-ship.
 * 09:30, 15:00, and 17:15 Asia/Hong_Kong. Callers use UTC cron
 * (`30 1 * * *`, `0 7 * * *`, `15 9 * * *`) because Hong Kong is UTC+8.
 */
async function handle(request: Request) {
  const authHeader = request.headers.get('authorization') || '';
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const body = await syncNestieeWooForCronOwners();
    const anyOk = body.results.some((row) => row.ok);
    const status = body.results.length > 0 && !anyOk ? 502 : 200;
    return NextResponse.json(body, { status });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sync failed';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function POST(request: Request) {
  return handle(request);
}

export async function GET(request: Request) {
  return handle(request);
}
