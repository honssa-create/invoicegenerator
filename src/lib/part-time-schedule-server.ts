import db from './db';
import { resolveKitchenOwnerUserId } from './kitchen-server';
import {
  PART_TIME_SCHEDULE_SHEET_GID,
  hongKongClock,
  parseScheduleGrid,
  snapshotSlotAt,
  type ScheduleGrid,
  type SnapshotSlot,
} from './part-time-schedule';
import { fetchLiveScheduleGrid, ScheduleSheetError } from './part-time-schedule-google';

export interface ScheduleSnapshotSummary {
  id: number;
  snapshotDate: string;
  slot: SnapshotSlot;
  capturedAt: string;
  title: string;
}

export interface ScheduleSnapshot extends ScheduleSnapshotSummary {
  grid: ScheduleGrid;
}

interface SnapshotRow {
  id: number;
  snapshot_date: string;
  slot: string;
  captured_at: string;
  title: string | null;
  payload_json: string;
}

function hkNowStamp(): string {
  const clock = hongKongClock();
  const hh = String(clock.hour).padStart(2, '0');
  const mm = String(clock.minute).padStart(2, '0');
  return `${clock.date} ${hh}:${mm}:00`;
}

function parsePayload(raw: string): ScheduleGrid {
  try {
    const parsed = JSON.parse(raw) as ScheduleGrid;
    if (parsed && Array.isArray(parsed.headers) && Array.isArray(parsed.rows)) {
      return {
        title: parsed.title || '',
        headers: parsed.headers.map(String),
        rows: parsed.rows.map((row) => (Array.isArray(row) ? row.map(String) : [])),
        sheet: parsed.sheet,
      };
    }
  } catch {
    /* fall through */
  }
  return parseScheduleGrid([]);
}

function toSummary(row: SnapshotRow): ScheduleSnapshotSummary {
  return {
    id: row.id,
    snapshotDate: row.snapshot_date,
    slot: row.slot === '17:00' ? '17:00' : '10:00',
    capturedAt: row.captured_at,
    title: row.title || '',
  };
}

export async function scheduleOwnerUserId(): Promise<number> {
  return resolveKitchenOwnerUserId();
}

export async function listScheduleSnapshots(ownerId: number): Promise<ScheduleSnapshotSummary[]> {
  const rows = (await db
    .prepare(
      `SELECT id, snapshot_date, slot, captured_at, title, payload_json
       FROM part_time_schedule_snapshots
       WHERE user_id = ?
       ORDER BY snapshot_date DESC, slot DESC, id DESC`,
    )
    .all(ownerId)) as SnapshotRow[];
  return rows.map(toSummary);
}

export async function getScheduleSnapshot(
  ownerId: number,
  snapshotDate: string,
  slot: SnapshotSlot,
): Promise<ScheduleSnapshot | null> {
  const row = (await db
    .prepare(
      `SELECT id, snapshot_date, slot, captured_at, title, payload_json
       FROM part_time_schedule_snapshots
       WHERE user_id = ? AND snapshot_date = ? AND slot = ?`,
    )
    .get(ownerId, snapshotDate, slot)) as SnapshotRow | undefined;
  if (!row) return null;
  return { ...toSummary(row), grid: parsePayload(row.payload_json) };
}

export async function getLatestScheduleSnapshot(ownerId: number): Promise<ScheduleSnapshot | null> {
  const row = (await db
    .prepare(
      `SELECT id, snapshot_date, slot, captured_at, title, payload_json
       FROM part_time_schedule_snapshots
       WHERE user_id = ?
       ORDER BY snapshot_date DESC, slot DESC, id DESC
       LIMIT 1`,
    )
    .get(ownerId)) as SnapshotRow | undefined;
  if (!row) return null;
  return { ...toSummary(row), grid: parsePayload(row.payload_json) };
}

export async function saveScheduleSnapshot(
  ownerId: number,
  grid: ScheduleGrid,
  snapshotDate: string,
  slot: SnapshotSlot,
  capturedAt = hkNowStamp(),
): Promise<ScheduleSnapshotSummary> {
  await db
    .prepare(
      `INSERT INTO part_time_schedule_snapshots
         (user_id, snapshot_date, slot, captured_at, title, sheet_gid, payload_json)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (user_id, snapshot_date, slot) DO UPDATE SET
         captured_at = EXCLUDED.captured_at,
         title = EXCLUDED.title,
         payload_json = EXCLUDED.payload_json`,
    )
    .run(
      ownerId,
      snapshotDate,
      slot,
      capturedAt,
      grid.title,
      PART_TIME_SCHEDULE_SHEET_GID,
      JSON.stringify(grid),
    );

  const saved = await getScheduleSnapshot(ownerId, snapshotDate, slot);
  if (!saved) throw new Error('Snapshot was not stored');
  return saved;
}

export async function captureScheduleSnapshot(ownerId?: number): Promise<{
  ownerId: number;
  snapshot: ScheduleSnapshotSummary;
}> {
  const resolvedOwner = ownerId ?? (await scheduleOwnerUserId());
  const grid = await fetchLiveScheduleGrid();
  const { snapshotDate, slot } = snapshotSlotAt();
  const snapshot = await saveScheduleSnapshot(resolvedOwner, grid, snapshotDate, slot);
  return { ownerId: resolvedOwner, snapshot };
}

export async function loadLiveOrFallback(ownerId: number): Promise<{
  source: 'live' | 'snapshot';
  grid: ScheduleGrid;
  liveError: string | null;
  snapshot: ScheduleSnapshotSummary | null;
}> {
  try {
    const grid = await fetchLiveScheduleGrid();
    return { source: 'live', grid, liveError: null, snapshot: null };
  } catch (err) {
    const liveError =
      err instanceof ScheduleSheetError
        ? err.message
        : err instanceof Error
          ? err.message
          : 'Unable to read the Google Sheet';
    const latest = await getLatestScheduleSnapshot(ownerId);
    if (!latest) {
      throw new ScheduleSheetError(liveError, err instanceof ScheduleSheetError ? err.status : 502);
    }
    return {
      source: 'snapshot',
      grid: latest.grid,
      liveError,
      snapshot: latest,
    };
  }
}
