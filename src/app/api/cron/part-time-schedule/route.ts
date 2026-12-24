import { NextResponse } from 'next/server';
import { captureScheduleSnapshot } from '@/lib/part-time-schedule-server';
import { snapshotSlotAt } from '@/lib/part-time-schedule';

/**
 * Save a read-only copy of the part-time Google Sheet.
 * Intended at 10:00 and 17:00 Asia/Hong_Kong. Does not write to the Sheet.
 */
async function handle(request: Request) {
  const authHeader = request.headers.get('authorization') || '';
  const cronSecret = process.env.CRON_SECRET;
  if (!cronSecret || authHeader !== `Bearer ${cronSecret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const slot = snapshotSlotAt();
    const result = await captureScheduleSnapshot();
    return NextResponse.json({
      ok: true,
      snapshotDate: slot.snapshotDate,
      slot: slot.slot,
      ...result,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Snapshot failed';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}

export async function POST(request: Request) {
  return handle(request);
}

export async function GET(request: Request) {
  return handle(request);
}
