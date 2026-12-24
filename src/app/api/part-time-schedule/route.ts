import { NextResponse } from 'next/server';
import { requireApiAccess } from '@/lib/api-guard';
import { resolveDataOwnerId } from '@/lib/org-server';
import { isSnapshotSlot } from '@/lib/part-time-schedule';
import { ScheduleSheetError } from '@/lib/part-time-schedule-google';
import {
  getScheduleSnapshot,
  listScheduleSnapshots,
  loadLiveOrFallback,
} from '@/lib/part-time-schedule-server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  const session = await requireApiAccess(request, 'part_time_schedule');
  if (session instanceof NextResponse) return session;

  const ownerId = await resolveDataOwnerId(session);
  const url = new URL(request.url);
  const snapshotDate = url.searchParams.get('date')?.trim() || '';
  const slotParam = url.searchParams.get('slot')?.trim() || '';

  try {
    const snapshots = await listScheduleSnapshots(ownerId);

    if (snapshotDate || slotParam) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate) || !isSnapshotSlot(slotParam)) {
        return NextResponse.json({ error: '請選擇日期及 10:00 或 17:00 副本' }, { status: 400 });
      }
      const snapshot = await getScheduleSnapshot(ownerId, snapshotDate, slotParam);
      if (!snapshot) {
        return NextResponse.json({ error: '找不到這份已儲存副本' }, { status: 404 });
      }
      return NextResponse.json({
        source: 'snapshot',
        liveError: null,
        snapshot,
        snapshots,
        grid: snapshot.grid,
      });
    }

    const live = await loadLiveOrFallback(ownerId);
    return NextResponse.json({
      source: live.source,
      liveError: live.liveError,
      snapshot: live.snapshot,
      snapshots,
      grid: live.grid,
    });
  } catch (err) {
    const status = err instanceof ScheduleSheetError ? err.status : 500;
    const message = err instanceof Error ? err.message : '無法載入兼職工作表';
    return NextResponse.json({ error: message }, { status });
  }
}
