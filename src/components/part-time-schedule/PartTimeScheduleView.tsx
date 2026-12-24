'use client';

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import { useAuth } from '@/components/AuthProvider';
import { BTN, TITLE, bi } from '@/lib/ui-labels';
import {
  ALL_DAYS_VALUE,
  DEFAULT_SCHEDULE_COLUMN_WIDTHS,
  canShowScheduleUpload,
  coveringMerge,
  defaultScheduleWindow,
  defaultWindowBodyIndexes,
  filterScheduleRows,
  formatScheduleWindowLabel,
  hongKongClock,
  isScheduleDateLabel,
  isTodayScheduleRow,
  rowMatchesQuery,
  scheduleDateLabels,
  scheduleLabelRangeBodyIndexes,
  scheduleLabelsToIsoRange,
  visibleColumnIndexes,
  visibleMergeColSpan,
  visibleMergeOriginCol,
  type ScheduleCell,
  type ScheduleGrid,
  type SnapshotSlot,
} from '@/lib/part-time-schedule';

interface SnapshotSummary {
  id: number;
  snapshotDate: string;
  slot: SnapshotSlot;
  capturedAt: string;
  title: string;
}

interface ScheduleResponse {
  source: 'live' | 'snapshot';
  liveError: string | null;
  snapshot: SnapshotSummary | null;
  snapshots: SnapshotSummary[];
  grid: ScheduleGrid;
  canUpload?: boolean;
  stored?: boolean;
  unchanged?: boolean;
  error?: string;
}

const SHEET_FONT = 'Arial, "Noto Sans TC", "PingFang TC", sans-serif';

function ScheduleCellText({
  cell,
  forceBold,
  suffix,
}: {
  cell: ScheduleCell | undefined;
  forceBold?: boolean;
  suffix?: string;
}) {
  const text = cell?.text || '';
  const runs = cell?.runs;
  if (!runs?.length) {
    return (
      <>
        {text}
        {suffix || ''}
      </>
    );
  }
  return (
    <>
      {runs.map((run, index) => (
        <span
          key={index}
          style={{
            fontWeight: forceBold || run.bold ? 700 : 400,
            color: run.fg || undefined,
          }}
        >
          {run.text}
        </span>
      ))}
      {suffix || ''}
    </>
  );
}

function cellStyle(cell: ScheduleCell | undefined, width: number): CSSProperties {
  return {
    width,
    minWidth: width,
    maxWidth: width,
    background: cell?.bg || '#ffffff',
    color: cell?.fg || '#000000',
    fontWeight: cell?.bold && !cell.runs?.length ? 700 : 400,
    fontFamily: SHEET_FONT,
    fontSize: 13,
    textAlign: 'center',
    verticalAlign: 'middle',
    whiteSpace: 'pre-wrap',
    border: '1px solid #d0d0d0',
    padding: '2px 3px',
    lineHeight: 1.25,
  };
}

export default function PartTimeScheduleView() {
  const { user } = useAuth();
  const [data, setData] = useState<ScheduleResponse | null>(null);
  const [canUpload, setCanUpload] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [dateLabel, setDateLabel] = useState('');
  const [rangeStart, setRangeStart] = useState('');
  const [rangeEnd, setRangeEnd] = useState('');
  const [snapshotDate, setSnapshotDate] = useState('');
  const [snapshotSlot, setSnapshotSlot] = useState<SnapshotSlot | ''>('');
  const [viewingSnapshot, setViewingSnapshot] = useState(false);
  const [showHiddenRows, setShowHiddenRows] = useState(true);
  const [snapshotId, setSnapshotId] = useState('');
  const [uploadBusy, setUploadBusy] = useState(false);
  const [uploadMessage, setUploadMessage] = useState('');
  const fieldClass =
    'w-full min-h-[44px] rounded-lg border border-gray-300 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand-500';

  const load = useCallback(async (date?: string, slot?: string, id?: string) => {
    setError('');
    const params = new URLSearchParams();
    if (id) {
      params.set('id', id);
    } else if (date && slot) {
      params.set('date', date);
      params.set('slot', slot);
    }
    const res = await fetch(`/api/part-time-schedule${params.toString() ? `?${params}` : ''}`);
    const body = (await res.json().catch(() => ({}))) as ScheduleResponse;
    if (typeof body.canUpload === 'boolean') setCanUpload(body.canUpload);
    if (!res.ok) throw new Error(body.error || '無法載入燉製排程');
    setData(body);
    setCanUpload(Boolean(body.canUpload));
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '無法載入燉製排程');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const snapshotDates = useMemo(() => {
    const dates = new Set((data?.snapshots || []).map((row) => row.snapshotDate));
    return Array.from(dates);
  }, [data]);

  const slotsForDate = useMemo(() => {
    if (!snapshotDate) return [] as SnapshotSlot[];
    return Array.from(
      new Set(
        (data?.snapshots || [])
          .filter((row) => row.snapshotDate === snapshotDate)
          .map((row) => row.slot),
      ),
    );
  }, [data, snapshotDate]);

  const grid = data?.grid;
  const dateOptions = useMemo(() => (grid ? scheduleDateLabels(grid) : []), [grid]);
  const columns = useMemo(() => (grid ? visibleColumnIndexes(grid) : []), [grid]);
  const todayClock = hongKongClock();
  const windowRange = defaultScheduleWindow(todayClock);
  const showingAllDays = dateLabel === ALL_DAYS_VALUE;
  const jumpingToDay = Boolean(dateLabel) && !showingAllDays;
  const customRange = scheduleLabelsToIsoRange(rangeStart, rangeEnd, todayClock);
  const usingCustomRange = Boolean(customRange) && !jumpingToDay && !showingAllDays;
  const filtering = Boolean(query.trim() || jumpingToDay || (!showingAllDays && !query.trim()));
  const visibleBodyIndexes = useMemo(() => {
    if (!grid) return [] as number[];
    if (jumpingToDay) {
      const kept = new Set(filterScheduleRows(grid.rows, query, dateLabel, columns));
      return grid.rows.flatMap((row, index) => (kept.has(row) ? [index] : []));
    }
    if (showingAllDays) {
      if (!query.trim()) return grid.rows.map((_, index) => index);
      return grid.rows.flatMap((row, index) => (rowMatchesQuery(row, query, columns) ? [index] : []));
    }
    const indexes = usingCustomRange
      ? scheduleLabelRangeBodyIndexes(grid.rows, rangeStart, rangeEnd, todayClock)
      : query.trim()
        ? grid.rows.flatMap((row, index) => (rowMatchesQuery(row, query, columns) ? [index] : []))
        : defaultWindowBodyIndexes(grid.rows, todayClock);
    if (!usingCustomRange || !query.trim()) return indexes;
    return indexes.filter((index) => rowMatchesQuery(grid.rows[index], query, columns));
  }, [grid, query, dateLabel, jumpingToDay, showingAllDays, usingCustomRange, rangeStart, rangeEnd, todayClock.date, columns]);
  const filteredRows = useMemo(() => {
    if (!grid) return [] as string[][];
    return visibleBodyIndexes.map((index) => grid.rows[index]);
  }, [grid, visibleBodyIndexes]);
  const filteredBodyIndexes = visibleBodyIndexes;
  const shownRangeLabel = jumpingToDay
    ? dateLabel
    : showingAllDays
      ? bi('All days', '全部日子')
      : customRange
        ? `${formatScheduleWindowLabel(customRange.start)}–${formatScheduleWindowLabel(customRange.end)}`
        : `${formatScheduleWindowLabel(windowRange.start)}–${formatScheduleWindowLabel(windowRange.end)}`;
  const widths = grid?.sheet?.columnWidths?.length
    ? grid.sheet.columnWidths
    : DEFAULT_SCHEDULE_COLUMN_WIDTHS;

  const openSnapshot = async () => {
    if (snapshotId) {
      setLoading(true);
      setViewingSnapshot(true);
      try {
        await load(undefined, undefined, snapshotId);
      } catch (err) {
        setError(err instanceof Error ? err.message : '無法載入副本');
      } finally {
        setLoading(false);
      }
      return;
    }
    if (!snapshotDate || !snapshotSlot) return;
    setLoading(true);
    setViewingSnapshot(true);
    try {
      await load(snapshotDate, snapshotSlot);
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法載入副本');
    } finally {
      setLoading(false);
    }
  };

  const openLive = async () => {
    setLoading(true);
    setViewingSnapshot(false);
    setSnapshotDate('');
    setSnapshotSlot('');
    setSnapshotId('');
    try {
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法載入燉製排程');
    } finally {
      setLoading(false);
    }
  };

  const uploadCopy = async (file: File | null) => {
    if (!file) return;
    setUploadBusy(true);
    setUploadMessage('');
    setError('');
    try {
      const form = new FormData();
      form.set('file', file);
      const res = await fetch('/api/part-time-schedule', { method: 'POST', body: form });
      const body = (await res.json().catch(() => ({}))) as ScheduleResponse;
      if (!res.ok) throw new Error(body.error || '無法儲存副本');
      setData(body);
      setCanUpload(true);
      setViewingSnapshot(false);
      setSnapshotDate('');
      setSnapshotSlot('');
      setSnapshotId('');
      setUploadMessage(
        body.unchanged
          ? bi('The latest saved copy already matches this file. Older copies were kept.', '最新副本內容相同，沒有取代顯示中的副本。舊副本仍保留。')
          : bi('Saved a new copy. The schedule now shows this upload.', '已儲存新副本。工作表現在顯示這次上載。'),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '無法儲存副本');
    } finally {
      setUploadBusy(false);
    }
  };

  const sheetTable = grid?.sheet?.table;
  const merges = grid?.sheet?.merges ?? [];
  const showUpload = canShowScheduleUpload({ role: user?.role, canUpload: canUpload || data?.canUpload });

  return (
    <div className="part-time-schedule-print-root">
      <div className="page-header">
        <div>
          <h1 className="page-title">{TITLE.partTimeSchedule}</h1>
          <p className="part-time-schedule-no-print mt-1 text-sm text-gray-600">
            {bi(
              'Read-only copy of the stew schedule. Saved at 10:00 and 17:00 Hong Kong time.',
              '唯讀顯示燉製排程。每日香港時間 10:00 及 17:00 儲存副本。',
            )}
          </p>
          <p className="part-time-schedule-print-range mt-1 text-sm text-gray-700">
            {bi(`Shown dates: ${shownRangeLabel}`, `顯示日子：${shownRangeLabel}`)}
          </p>
        </div>
        <div className="page-actions part-time-schedule-no-print">
          <button
            type="button"
            onClick={() => window.print()}
            className="btn border border-gray-300 bg-white text-gray-800 hover:border-gray-900"
          >
            {BTN.print}
          </button>
        </div>
      </div>

      <div className="part-time-schedule-no-print mb-4 grid gap-3 rounded-xl border border-gray-200 bg-white p-4 shadow-sm lg:grid-cols-2">
        <div className="flex flex-wrap items-end gap-2">
          <button
            type="button"
            className={`btn ${
              !viewingSnapshot
                ? 'bg-brand-600 text-white hover:bg-brand-700'
                : 'border border-gray-300 bg-white text-gray-800 hover:bg-gray-50'
            }`}
            onClick={() => void openLive()}
          >
            {bi('Latest sheet', '最新工作表')}
          </button>
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('Saved copy', '已儲存副本')}</span>
            <select
              className={`${fieldClass} min-w-[16rem]`}
              value={snapshotId}
              onChange={(event) => {
                setSnapshotId(event.target.value);
                setSnapshotDate('');
                setSnapshotSlot('');
              }}
            >
              <option value="">{bi('Choose a saved copy', '選擇已儲存副本')}</option>
              {(data?.snapshots || []).map((row) => (
                <option key={row.id} value={String(row.id)}>
                  #{row.id} · {row.snapshotDate} {row.slot} · {row.capturedAt}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('Saved copy date', '副本日期')}</span>
            <select
              className={`${fieldClass} min-w-[10rem]`}
              value={snapshotDate}
              onChange={(event) => {
                setSnapshotDate(event.target.value);
                setSnapshotSlot('');
              }}
            >
              <option value="">{bi('Choose date', '選擇日期')}</option>
              {snapshotDates.map((date) => (
                <option key={date} value={date}>
                  {date}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('Copy time', '副本時間')}</span>
            <select
              className={`${fieldClass} min-w-[8rem]`}
              value={snapshotSlot}
              onChange={(event) => setSnapshotSlot(event.target.value as SnapshotSlot | '')}
              disabled={!snapshotDate}
            >
              <option value="">{bi('Choose time', '選擇時間')}</option>
              {slotsForDate.map((slot) => (
                <option key={slot} value={slot}>
                  {slot}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="btn border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 disabled:opacity-50"
            disabled={!snapshotId && (!snapshotDate || !snapshotSlot)}
            onClick={() => void openSnapshot()}
          >
            {bi('Open saved copy', '開啟已儲存副本')}
          </button>
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('Jump to day', '跳至日子')}</span>
            <select
              className={`${fieldClass} min-w-[9rem]`}
              value={dateLabel}
              onChange={(event) => {
                setDateLabel(event.target.value);
                setRangeStart('');
                setRangeEnd('');
              }}
            >
              <option value="">
                {bi('Default window', '預設範圍')}（{formatScheduleWindowLabel(windowRange.start)}–{formatScheduleWindowLabel(windowRange.end)}）
              </option>
              <option value={ALL_DAYS_VALUE}>{bi('All days', '全部日子')}</option>
              {dateOptions.map((label) => (
                <option key={label} value={label}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('Start date', '開始日子')}</span>
            <select
              className={`${fieldClass} min-w-[9rem]`}
              value={rangeStart}
              onChange={(event) => {
                setRangeStart(event.target.value);
                setDateLabel('');
              }}
            >
              <option value="">{bi('Default start', '預設開始')}</option>
              {dateOptions.map((label) => (
                <option key={`start-${label}`} value={label}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('End date', '結束日子')}</span>
            <select
              className={`${fieldClass} min-w-[9rem]`}
              value={rangeEnd}
              onChange={(event) => {
                setRangeEnd(event.target.value);
                setDateLabel('');
              }}
            >
              <option value="">{bi('Default end', '預設結束')}</option>
              {dateOptions.map((label) => (
                <option key={`end-${label}`} value={label}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {(rangeStart || rangeEnd) && (
            <button
              type="button"
              className="btn border border-gray-300 bg-white text-gray-800 hover:bg-gray-50"
              onClick={() => {
                setRangeStart('');
                setRangeEnd('');
              }}
            >
              {bi('Default window', '預設範圍')}
            </button>
          )}
          <label className="min-w-[12rem] flex-1 text-sm text-gray-700">
            <span className="mb-1 block">{bi('Search', '搜尋')}</span>
            <input
              className={fieldClass}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={bi('Date, task, or name', '日期、工作或人名')}
            />
          </label>
          <label className="flex items-center gap-2 pb-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={showHiddenRows}
              onChange={(event) => setShowHiddenRows(event.target.checked)}
            />
            {bi('Show past days hidden on the sheet', '顯示工作表上已隱藏的過去日子')}
          </label>
        </div>
      </div>

      <p className="part-time-schedule-no-print mb-3 text-sm text-gray-600">
        {bi(
          `Default view: ${formatScheduleWindowLabel(windowRange.start)} to ${formatScheduleWindowLabel(windowRange.end)} Hong Kong time. Today is highlighted. Choose a start date and end date, or use All days, Jump to day, Search, or a saved copy to open dates outside this window.`,
          `預設顯示 ${formatScheduleWindowLabel(windowRange.start)} 至 ${formatScheduleWindowLabel(windowRange.end)}（香港時間）。當日已標示。可自選開始日子及結束日子，或用全部日子、跳至日子、搜尋或已儲存副本查看範圍以外的日期。`,
        )}
      </p>

      {showUpload && (
        <div className="part-time-schedule-no-print mb-4 rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
          <p className="mb-2 text-sm text-gray-700">
            {bi(
              'Admin upload: store a JSON copy of the sheet. A new file replaces the displayed copy only when the content changed. Older copies stay available.',
              '管理員上載：儲存工作表 JSON 副本。內容有更改先會取代顯示中的副本。舊副本會保留。',
            )}
          </p>
          <label className="text-sm text-gray-700">
            <span className="mb-1 block">{bi('Upload schedule JSON', '上載工作表 JSON')}</span>
            <input
              type="file"
              accept="application/json,.json"
              disabled={uploadBusy}
              onChange={(event) => {
                const file = event.target.files?.[0] ?? null;
                event.target.value = '';
                void uploadCopy(file);
              }}
            />
          </label>
          {uploadBusy && <p className="mt-2 text-sm text-gray-500">{bi('Saving copy…', '正在儲存副本…')}</p>}
          {uploadMessage && <p className="mt-2 text-sm text-green-800">{uploadMessage}</p>}
        </div>
      )}

      {data?.source === 'snapshot' && (
        <p className="part-time-schedule-no-print mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {viewingSnapshot || data.snapshot
            ? bi(
                `Showing saved copy ${data.snapshot?.snapshotDate ?? ''} ${data.snapshot?.slot ?? ''} HKT.`,
                `正在顯示已儲存副本 ${data.snapshot?.snapshotDate ?? ''} ${data.snapshot?.slot ?? ''}（香港時間）。`,
              )
            : null}
          {data.liveError
            ? ` ${bi('The live Google Sheet could not be read, so this saved copy is shown.', '未能讀取網上工作表，因此顯示已儲存副本。')}`
            : ''}
        </p>
      )}

      {loading && <p className="part-time-schedule-no-print text-sm text-gray-500">{bi('Loading…', '載入中…')}</p>}
      {error && <p className="part-time-schedule-no-print mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">{error}</p>}

      {grid && !loading && (
        <div className="part-time-schedule-table-wrap overflow-hidden rounded-sm border border-[#c0c0c0] bg-white">
          <div className="part-time-schedule-table-scroll overflow-x-auto">
            {sheetTable ? (
              <table
                className="part-time-schedule-table border-collapse"
                style={{ fontFamily: SHEET_FONT, fontSize: 13, tableLayout: 'fixed' }}
              >
                <tbody>
                  {sheetTable.map((row, rowIndex) => {
                    const rowVisible = (index: number) => {
                      if (index < 2) return true;
                      if (filtering && !filteredBodyIndexes.includes(index - 2)) return false;
                      if (showingAllDays && !showHiddenRows && grid.sheet?.hiddenRows?.[index]) return false;
                      return true;
                    };
                    if (!rowVisible(rowIndex)) return null;
                    const mergeFits = (merge: { row: number; rowSpan: number } | null) => {
                      if (!merge) return false;
                      for (let r = merge.row; r < merge.row + merge.rowSpan; r++) {
                        if (!rowVisible(r)) return false;
                      }
                      return true;
                    };
                    return (
                      <tr key={rowIndex}>
                        {columns.map((colIndex) => {
                          if (rowIndex === 0 && colIndex !== columns[0]) return null;
                          const covering = coveringMerge(merges, rowIndex, colIndex);
                          const coveringFits = Boolean(covering && mergeFits(covering));
                          const originCol = coveringFits && covering ? visibleMergeOriginCol(covering, columns) : null;
                          if (coveringFits && originCol != null && !(covering!.row === rowIndex && originCol === colIndex)) {
                            return null;
                          }
                          const activeMerge = coveringFits && covering && originCol === colIndex ? covering : null;
                          const mergeColSpan = activeMerge ? visibleMergeColSpan(activeMerge, columns) : undefined;
                          const cell = row[colIndex];
                          const width = widths[colIndex] || 100;
                          const titleCell = rowIndex === 0 && colIndex === columns[0];
                          const rowLabel = (row[0]?.text || '').trim();
                          const todayRow = isTodayScheduleRow(rowLabel, todayClock);
                          const dateCell = todayRow && colIndex === 0;
                          return (
                            <td
                              key={colIndex}
                              rowSpan={activeMerge?.rowSpan}
                              colSpan={titleCell ? columns.length : mergeColSpan}
                              data-today={todayRow ? 'true' : undefined}
                              style={{
                                ...cellStyle(cell, width),
                                background: todayRow ? '#fde68a' : cell?.bg || '#ffffff',
                                boxShadow: todayRow ? 'inset 0 0 0 2px #d97706' : undefined,
                                fontWeight: todayRow || (cell?.bold && !cell.runs?.length) ? 700 : 400,
                                position: rowIndex <= 1 ? 'sticky' : undefined,
                                top: rowIndex === 0 ? 0 : rowIndex === 1 ? 28 : undefined,
                                zIndex: rowIndex <= 1 ? 2 : undefined,
                                textAlign: titleCell ? 'left' : 'center',
                                paddingLeft: titleCell ? 8 : 3,
                              }}
                            >
                              <ScheduleCellText
                                cell={cell}
                                forceBold={todayRow}
                                suffix={dateCell ? ' 今日' : undefined}
                              />
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <table
                className="part-time-schedule-table border-collapse"
                style={{ fontFamily: SHEET_FONT, fontSize: 13, tableLayout: 'fixed' }}
              >
                <thead>
                  <tr>
                    <th
                      colSpan={Math.max(columns.length, 1)}
                      style={cellStyle({ text: grid.title, bold: true }, 800)}
                    >
                      {grid.title}
                    </th>
                  </tr>
                  <tr>
                    {columns.map((index) => (
                      <th
                        key={index}
                        style={cellStyle({ text: grid.headers[index], bg: '#fff2cc', bold: true }, widths[index] || 100)}
                      >
                        {grid.headers[index]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {filteredRows.length === 0 && (
                    <tr>
                      <td
                        colSpan={Math.max(columns.length, 1)}
                        style={cellStyle({ text: '' }, 800)}
                      >
                        {bi('No matching rows.', '沒有符合的列。')}
                      </td>
                    </tr>
                  )}
                  {filteredRows.map((row, rowIndex) => {
                    const label = (row[0] || '').trim();
                    const weekend = row[1] === '六' || row[1] === '日';
                    const todayRow = isTodayScheduleRow(label, todayClock);
                    return (
                      <tr key={`${label}-${rowIndex}`} data-today={todayRow ? 'true' : undefined}>
                        {columns.map((index) => (
                          <td
                            key={index}
                            style={{
                              ...cellStyle(
                                {
                                  text: row[index] || '',
                                  bg: todayRow ? '#fde68a' : weekend && isScheduleDateLabel(label) ? '#d9d9d9' : undefined,
                                  bold: todayRow,
                                },
                                widths[index] || 100,
                              ),
                              boxShadow: todayRow ? 'inset 0 0 0 2px #d97706' : undefined,
                            }}
                          >
                            {todayRow && index === 0 ? `${row[index] || ''} 今日` : row[index] || ''}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
