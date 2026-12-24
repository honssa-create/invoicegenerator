import { NextResponse } from 'next/server';
import { requireApiAccess, requireApiAdmin } from '@/lib/api-guard';
import { resolveDataOwnerId } from '@/lib/org-server';
import { isSnapshotSlot } from '@/lib/part-time-schedule';
import { ScheduleSheetError } from '@/lib/part-time-schedule-google';
import {
  getScheduleSnapshot,
  getScheduleSnapshotById,
  listScheduleSnapshots,
  loadLiveOrFallback,
  uploadScheduleCopy,
} from '@/lib/part-time-schedule-server';

export const dynamic = 'force-dynamic';

async function readUploadPayload(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type') || '';
  if (contentType.includes('multipart/form-data')) {
    const form = await request.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      throw new ScheduleSheetError('Choose a schedule JSON file to upload', 400);
    }
    const text = await file.text();
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new ScheduleSheetError('The uploaded file is not valid JSON', 400);
    }
  }
  try {
    return (await request.json()) as unknown;
  } catch {
    throw new ScheduleSheetError('Upload a JSON schedule copy', 400);
  }
}

export async function GET(request: Request) {
  const session = await requireApiAccess(request, 'part_time_schedule');
  if (session instanceof NextResponse) return session;

  const ownerId = await resolveDataOwnerId(session);
  const canUpload = session.role === 'admin';
  const url = new URL(request.url);
  const snapshotId = Number(url.searchParams.get('id') || '');
  const snapshotDate = url.searchParams.get('date')?.trim() || '';
  const slotParam = url.searchParams.get('slot')?.trim() || '';
  let snapshots: Awaited<ReturnType<typeof listScheduleSnapshots>> = [];

  try {
    snapshots = await listScheduleSnapshots(ownerId);

    if (Number.isInteger(snapshotId) && snapshotId > 0) {
      const snapshot = await getScheduleSnapshotById(ownerId, snapshotId);
      if (!snapshot) {
        return NextResponse.json({ error: '找不到這份已儲存副本', canUpload, snapshots }, { status: 404 });
      }
      return NextResponse.json({
        source: 'snapshot',
        liveError: null,
        snapshot,
        snapshots,
        grid: snapshot.grid,
        canUpload,
      });
    }

    if (snapshotDate || slotParam) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(snapshotDate) || !isSnapshotSlot(slotParam)) {
        return NextResponse.json({ error: '請選擇日期及 10:00 或 17:00 副本', canUpload, snapshots }, { status: 400 });
      }
      const snapshot = await getScheduleSnapshot(ownerId, snapshotDate, slotParam);
      if (!snapshot) {
        return NextResponse.json({ error: '找不到這份已儲存副本', canUpload, snapshots }, { status: 404 });
      }
      return NextResponse.json({
        source: 'snapshot',
        liveError: null,
        snapshot,
        snapshots,
        grid: snapshot.grid,
        canUpload,
      });
    }

    const live = await loadLiveOrFallback(ownerId);
    return NextResponse.json({
      source: live.source,
      liveError: live.liveError,
      snapshot: live.snapshot,
      snapshots,
      grid: live.grid,
      canUpload,
    });
  } catch (err) {
    const status = err instanceof ScheduleSheetError ? err.status : 500;
    const message = err instanceof Error ? err.message : '無法載入燉製排程';
    return NextResponse.json(
      {
        error: message,
        canUpload,
        snapshots,
        source: null,
        liveError: message,
        snapshot: null,
        grid: null,
      },
      { status },
    );
  }
}

/** Admin-only: store a saved copy without reading or writing the Google Sheet. */
export async function POST(request: Request) {
  const session = await requireApiAdmin(request);
  if (session instanceof NextResponse) return session;

  try {
    const ownerId = await resolveDataOwnerId(session);
    const payload = await readUploadPayload(request);
    const result = await uploadScheduleCopy(ownerId, payload);
    const snapshots = await listScheduleSnapshots(ownerId);
    return NextResponse.json({
      ok: true,
      stored: result.stored,
      unchanged: result.unchanged,
      source: 'snapshot',
      liveError: null,
      snapshot: result.snapshot,
      snapshots,
      grid: result.grid,
      canUpload: true,
    });
  } catch (err) {
    const status = err instanceof ScheduleSheetError ? err.status : 500;
    const message = err instanceof Error ? err.message : '無法儲存燉製排程副本';
    return NextResponse.json({ error: message }, { status });
  }
}
