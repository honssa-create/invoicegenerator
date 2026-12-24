import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScheduleSheetError } from './part-time-schedule-google';

const {
  getSessionFromRequest,
  resolveDataOwnerId,
  requireAdmin,
  listScheduleSnapshots,
  loadLiveOrFallback,
  getScheduleSnapshot,
  getScheduleSnapshotById,
  uploadScheduleCopy,
} = vi.hoisted(() => ({
  getSessionFromRequest: vi.fn(),
  resolveDataOwnerId: vi.fn(async () => 7),
  requireAdmin: vi.fn(async () => true),
  listScheduleSnapshots: vi.fn(async () => []),
  loadLiveOrFallback: vi.fn(),
  getScheduleSnapshot: vi.fn(),
  getScheduleSnapshotById: vi.fn(),
  uploadScheduleCopy: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ getSessionFromRequest }));
vi.mock('@/lib/org-server', () => ({ resolveDataOwnerId }));
vi.mock('@/lib/permissions-server', () => ({ requireAdmin }));
vi.mock('@/lib/part-time-schedule-server', () => ({
  listScheduleSnapshots,
  loadLiveOrFallback,
  getScheduleSnapshot,
  getScheduleSnapshotById,
  uploadScheduleCopy,
}));

import { GET, POST } from '@/app/api/part-time-schedule/route';

const MISSING_SHEET =
  'Set GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY) and share the sheet with that service account as Viewer. The app only reads the sheet.';

const adminSession = {
  userId: 3,
  email: 'vanessa@example.com',
  name: 'Vanessa',
  role: 'admin' as const,
  permissions: ['part_time_schedule' as const],
  readOnlySections: [],
  ownerUserId: 7,
};

const operatorSession = {
  ...adminSession,
  userId: 8,
  email: 'staff@example.com',
  name: 'Staff',
  role: 'operator' as const,
};

const uploadedGrid = {
  title: '12月工作表',
  headers: ['日期', '星期', 'AM'],
  rows: [['12月24日', '四', 'Today work']],
};

describe('GET /api/part-time-schedule', () => {
  beforeEach(() => {
    getSessionFromRequest.mockReset();
    resolveDataOwnerId.mockReset();
    requireAdmin.mockReset();
    listScheduleSnapshots.mockReset();
    loadLiveOrFallback.mockReset();
    getScheduleSnapshot.mockReset();
    getScheduleSnapshotById.mockReset();
    uploadScheduleCopy.mockReset();
    resolveDataOwnerId.mockResolvedValue(7);
    requireAdmin.mockResolvedValue(true);
    listScheduleSnapshots.mockResolvedValue([]);
    getSessionFromRequest.mockResolvedValue(adminSession);
  });

  it('returns canUpload for an admin when the live sheet and saved copies are both missing', async () => {
    loadLiveOrFallback.mockRejectedValue(new ScheduleSheetError(MISSING_SHEET, 503));

    const res = await GET(new Request('http://localhost/api/part-time-schedule'));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe(MISSING_SHEET);
    expect(body.canUpload).toBe(true);
    expect(body.snapshots).toEqual([]);
    expect(body.grid).toBeNull();
  });

  it('does not grant upload on the same failed load for a non-admin', async () => {
    getSessionFromRequest.mockResolvedValue(operatorSession);
    loadLiveOrFallback.mockRejectedValue(new ScheduleSheetError(MISSING_SHEET, 503));

    const res = await GET(new Request('http://localhost/api/part-time-schedule'));
    expect(res.status).toBe(503);
    const body = await res.json();
    expect(body.error).toBe(MISSING_SHEET);
    expect(body.canUpload).toBe(false);
  });

  it('still returns the saved copy and canUpload when a snapshot exists', async () => {
    loadLiveOrFallback.mockResolvedValue({
      source: 'snapshot',
      liveError: MISSING_SHEET,
      snapshot: {
        id: 1,
        snapshotDate: '2026-12-24',
        slot: '10:00',
        capturedAt: '2026-12-24 10:00:00',
        title: '12月工作表',
      },
      grid: uploadedGrid,
    });

    const res = await GET(new Request('http://localhost/api/part-time-schedule'));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe('snapshot');
    expect(body.canUpload).toBe(true);
    expect(body.grid.rows[0][0]).toBe('12月24日');
  });
});

describe('POST /api/part-time-schedule', () => {
  beforeEach(() => {
    getSessionFromRequest.mockReset();
    resolveDataOwnerId.mockReset();
    requireAdmin.mockReset();
    listScheduleSnapshots.mockReset();
    uploadScheduleCopy.mockReset();
    resolveDataOwnerId.mockResolvedValue(7);
    requireAdmin.mockResolvedValue(true);
    getSessionFromRequest.mockResolvedValue(adminSession);
    listScheduleSnapshots.mockResolvedValue([
      {
        id: 1,
        snapshotDate: '2026-12-24',
        slot: '10:00',
        capturedAt: '2026-12-24 13:16:00',
        title: '12月工作表',
      },
    ]);
  });

  it('stores the first uploaded copy and returns it for the page to display', async () => {
    uploadScheduleCopy.mockResolvedValue({
      stored: true,
      unchanged: false,
      snapshot: {
        id: 1,
        snapshotDate: '2026-12-24',
        slot: '10:00',
        capturedAt: '2026-12-24 13:16:00',
        title: '12月工作表',
      },
      grid: uploadedGrid,
    });

    const res = await POST(
      new Request('http://localhost/api/part-time-schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(uploadedGrid),
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.stored).toBe(true);
    expect(body.source).toBe('snapshot');
    expect(body.canUpload).toBe(true);
    expect(body.grid.rows[0][2]).toBe('Today work');
    expect(uploadScheduleCopy).toHaveBeenCalledWith(7, uploadedGrid);
  });

  it('rejects a non-admin upload', async () => {
    getSessionFromRequest.mockResolvedValue(operatorSession);
    requireAdmin.mockResolvedValue(false);

    const res = await POST(
      new Request('http://localhost/api/part-time-schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(uploadedGrid),
      }),
    );
    expect(res.status).toBe(403);
    expect(uploadScheduleCopy).not.toHaveBeenCalled();
  });
});
