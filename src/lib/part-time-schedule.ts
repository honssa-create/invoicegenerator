/** Client-safe types and helpers for the part-time work schedule (兼職工作表). */

export const PART_TIME_SCHEDULE_SPREADSHEET_ID = '18pSEEw5VaBOrokDwGS3Uc3r0Uff2BcjGw4wvUmLjZBM';
export const PART_TIME_SCHEDULE_SHEET_GID = 340108317;
export const PART_TIME_SCHEDULE_SHEET_NAME = 'Grok - part time work - OCT';

export const SNAPSHOT_SLOTS = ['10:00', '17:00'] as const;
export type SnapshotSlot = (typeof SNAPSHOT_SLOTS)[number];

export const HONG_KONG_TZ = 'Asia/Hong_Kong';

export interface ScheduleCellFormat {
  bg?: string;
  fg?: string;
  bold?: boolean;
}

/** One styled slice of a cell. Concatenated `text` values must equal the cell text. */
export interface ScheduleTextRun {
  text: string;
  bold?: boolean;
  fg?: string;
}

export interface ScheduleCell {
  text: string;
  bg?: string;
  fg?: string;
  bold?: boolean;
  /** Partial formatting from Google Sheets textFormatRuns. Omitted on older copies. */
  runs?: ScheduleTextRun[];
}

export interface SheetsTextFormatRun {
  startIndex?: number;
  format?: {
    bold?: boolean;
    foregroundColor?: { red?: number; green?: number; blue?: number };
  };
}

export interface ScheduleMerge {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

/** Full tab layout, including title/header rows, merges, and sheet colors. */
export interface ScheduleSheetLayout {
  columnWidths: number[];
  hiddenColumns: number[];
  hiddenRows: boolean[];
  merges: ScheduleMerge[];
  table: ScheduleCell[][];
}

export interface ScheduleGrid {
  title: string;
  headers: string[];
  rows: string[][];
  sheet?: ScheduleSheetLayout;
}

export const SCHEDULE_COLUMN_COUNT = 10;
export const DEFAULT_SCHEDULE_COLUMN_WIDTHS = [100, 49, 411, 36, 448, 96, 120, 285, 145, 322];
export const DEFAULT_WINDOW_DAYS_BEFORE = 2;
export const DEFAULT_WINDOW_DAYS_AFTER = 10;
export const ALL_DAYS_VALUE = '__all__';

export interface HongKongClock {
  date: string;
  hour: number;
  minute: number;
}

const DATE_LABEL_RE = /^(\d{1,2})月(\d{1,2})日$/;

export function isSnapshotSlot(value: string | null | undefined): value is SnapshotSlot {
  return value === '10:00' || value === '17:00';
}

export function hongKongClock(now: Date = new Date()): HongKongClock {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: HONG_KONG_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value ?? '';
  return {
    date: `${pick('year')}-${pick('month')}-${pick('day')}`,
    hour: Number(pick('hour')),
    minute: Number(pick('minute')),
  };
}

export function addCalendarDays(isoDate: string, days: number): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day + days));
  const yyyy = utc.getUTCFullYear();
  const mm = String(utc.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(utc.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

/**
 * Twice-daily snapshot slot in Asia/Hong_Kong.
 * 10:00–16:59 → today's 10:00 copy; 17:00–23:59 → today's 17:00 copy;
 * 00:00–09:59 → yesterday's 17:00 copy.
 */
export function snapshotSlotAt(now: Date = new Date()): { snapshotDate: string; slot: SnapshotSlot } {
  const clock = hongKongClock(now);
  if (clock.hour >= 10 && clock.hour < 17) {
    return { snapshotDate: clock.date, slot: '10:00' };
  }
  if (clock.hour >= 17) {
    return { snapshotDate: clock.date, slot: '17:00' };
  }
  return { snapshotDate: addCalendarDays(clock.date, -1), slot: '17:00' };
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const input = text.replace(/^\uFEFF/, '');

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
      continue;
    }
    if (ch === ',') {
      row.push(cell);
      cell = '';
      continue;
    }
    if (ch === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      continue;
    }
    if (ch === '\r') continue;
    cell += ch;
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function cellText(value: unknown): string {
  if (value == null) return '';
  return String(value);
}

function padRow(row: unknown[], width: number): string[] {
  const next = row.map(cellText);
  while (next.length < width) next.push('');
  return next;
}

function rowHasContent(row: string[]): boolean {
  return row.some((cell) => cell.trim() !== '');
}

function looksLikeHeader(row: string[]): boolean {
  return row.some((cell) => cell.replace(/\s/g, '').includes('日期'));
}

/** Turn a raw Sheets/CSV matrix into the title, header labels, and body rows. */
export function parseScheduleGrid(values: unknown[][]): ScheduleGrid {
  const matrix = values.map((row) => (Array.isArray(row) ? row.map(cellText) : [cellText(row)]));
  let headerIndex = matrix.findIndex(looksLikeHeader);
  if (headerIndex < 0) headerIndex = matrix.length > 1 ? 1 : 0;

  const titleRows = matrix.slice(0, headerIndex).filter(rowHasContent);
  const title = titleRows
    .map((row) => row.find((cell) => cell.trim()) || '')
    .filter(Boolean)
    .join(' ');

  const headerSource = matrix[headerIndex] ?? [];
  let width = headerSource.length;
  for (const row of matrix) width = Math.max(width, row.length);
  width = Math.max(width, 1);

  const headers = padRow(headerSource, width).map((label, index) => label.trim() || (index === 3 ? '' : `欄${index + 1}`));

  const body = matrix.slice(headerIndex + 1).map((row) => padRow(row, width));
  while (body.length > 0 && !rowHasContent(body[body.length - 1])) body.pop();

  return { title, headers, rows: body };
}

function rgbToHex(color: { red?: number; green?: number; blue?: number } | undefined): string | undefined {
  if (!color) return undefined;
  const r = Math.round((color.red ?? 0) * 255);
  const g = Math.round((color.green ?? 0) * 255);
  const b = Math.round((color.blue ?? 0) * 255);
  if (r === 255 && g === 255 && b === 255) return undefined;
  if (r === 0 && g === 0 && b === 0 && color.red == null && color.green == null && color.blue == null) {
    return undefined;
  }
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
}

export interface SheetsGridPayload {
  merges?: { startRowIndex?: number; endRowIndex?: number; startColumnIndex?: number; endColumnIndex?: number }[];
  data?: {
    rowData?: {
      values?: {
        formattedValue?: string;
        textFormatRuns?: SheetsTextFormatRun[];
        effectiveFormat?: {
          backgroundColor?: { red?: number; green?: number; blue?: number };
          textFormat?: {
            bold?: boolean;
            foregroundColor?: { red?: number; green?: number; blue?: number };
          };
        };
      }[];
    }[];
    rowMetadata?: { hiddenByUser?: boolean; pixelSize?: number }[];
    columnMetadata?: { hiddenByUser?: boolean; pixelSize?: number }[];
  }[];
}

function runStyleKey(run: ScheduleTextRun): string {
  return `${run.bold ? '1' : '0'}|${run.fg || ''}`;
}

/**
 * Convert Google Sheets textFormatRuns into cell runs.
 * startIndex is a UTF-16 offset, matching JavaScript string indexes.
 * Unspecified bold/color inherit the cell format. Returns undefined when the
 * runs do not change bold or color inside the cell.
 */
export function scheduleRunsFromTextFormatRuns(
  text: string,
  cellBold: boolean,
  cellFg: string | undefined,
  textFormatRuns: SheetsTextFormatRun[] | undefined,
): ScheduleTextRun[] | undefined {
  if (!text || !Array.isArray(textFormatRuns) || textFormatRuns.length === 0) return undefined;

  const runs: ScheduleTextRun[] = [];
  const pushSlice = (slice: string, bold: boolean, fg: string | undefined) => {
    if (!slice) return;
    const next: ScheduleTextRun = { text: slice };
    if (bold) next.bold = true;
    if (fg && fg !== '#000000') next.fg = fg;
    const prev = runs[runs.length - 1];
    if (prev && runStyleKey(prev) === runStyleKey(next)) {
      prev.text += next.text;
      return;
    }
    runs.push(next);
  };

  const firstStart = Math.max(0, Math.min(text.length, textFormatRuns[0]?.startIndex ?? 0));
  if (firstStart > 0) pushSlice(text.slice(0, firstStart), cellBold, cellFg);

  for (let i = 0; i < textFormatRuns.length; i++) {
    const run = textFormatRuns[i];
    const start = Math.max(0, Math.min(text.length, run.startIndex ?? 0));
    const rawEnd = i + 1 < textFormatRuns.length ? (textFormatRuns[i + 1].startIndex ?? text.length) : text.length;
    const end = Math.max(start, Math.min(text.length, rawEnd));
    const format = run.format ?? {};
    const bold = typeof format.bold === 'boolean' ? format.bold : cellBold;
    const fg = rgbToHex(format.foregroundColor) ?? cellFg;
    pushSlice(text.slice(start, end), bold, fg);
  }

  if (runs.map((run) => run.text).join('') !== text) return undefined;
  const hasPartialBold = runs.some((run) => Boolean(run.bold)) && runs.some((run) => !run.bold);
  const hasPartialFg = runs.some((run) => (run.fg || '') !== (runs[0]?.fg || ''));
  if (!hasPartialBold && !hasPartialFg) return undefined;
  return runs;
}

/** Convert a Sheets API grid payload into the schedule grid used by the UI. */
export function parseSheetsGridPayload(payload: SheetsGridPayload, columnCount = SCHEDULE_COLUMN_COUNT): ScheduleGrid {
  const block = payload.data?.[0];
  const rowData = block?.rowData ?? [];
  const table: ScheduleCell[][] = rowData.map((row) => {
    const values = row.values ?? [];
    const cells: ScheduleCell[] = [];
    for (let col = 0; col < columnCount; col++) {
      const cell = values[col] ?? {};
      const format = cell.effectiveFormat;
      const next: ScheduleCell = { text: cell.formattedValue ?? '' };
      const bg = rgbToHex(format?.backgroundColor);
      const fg = rgbToHex(format?.textFormat?.foregroundColor);
      if (bg) next.bg = bg;
      if (fg && fg !== '#000000') next.fg = fg;
      if (format?.textFormat?.bold) next.bold = true;
      const runs = scheduleRunsFromTextFormatRuns(
        next.text,
        Boolean(format?.textFormat?.bold),
        next.fg,
        cell.textFormatRuns,
      );
      if (runs) next.runs = runs;
      cells.push(next);
    }
    return cells;
  });

  while (table.length > 0 && table[table.length - 1].every((cell) => !cell.text.trim())) {
    table.pop();
  }

  const values = table.map((row) => row.map((cell) => cell.text));
  const grid = parseScheduleGrid(values);
  const columnMeta = block?.columnMetadata ?? [];
  const rowMeta = block?.rowMetadata ?? [];
  grid.sheet = {
    columnWidths: Array.from({ length: columnCount }, (_, i) => columnMeta[i]?.pixelSize || DEFAULT_SCHEDULE_COLUMN_WIDTHS[i] || 100),
    hiddenColumns: columnMeta
      .map((col, i) => (col.hiddenByUser ? i : -1))
      .filter((i) => i >= 0 && i < columnCount),
    hiddenRows: table.map((_, i) => Boolean(rowMeta[i]?.hiddenByUser)),
    merges: (payload.merges ?? [])
      .map((merge) => ({
        row: merge.startRowIndex ?? 0,
        col: merge.startColumnIndex ?? 0,
        rowSpan: Math.max(1, (merge.endRowIndex ?? 0) - (merge.startRowIndex ?? 0)),
        colSpan: Math.max(1, (merge.endColumnIndex ?? 0) - (merge.startColumnIndex ?? 0)),
      }))
      .filter((merge) => merge.row < table.length && merge.col < columnCount),
    table,
  };
  return grid;
}

export function attachSheetLayout(grid: ScheduleGrid, layout: ScheduleSheetLayout): ScheduleGrid {
  return { ...grid, sheet: layout };
}

function scheduleColumnWidth(grid: ScheduleGrid): number {
  const tableWidth = grid.sheet?.table.reduce((max, row) => Math.max(max, row.length), 0) || 0;
  return Math.max(tableWidth, grid.headers.length, 0);
}

export function sheetColumnIndexes(grid: ScheduleGrid): number[] {
  return Array.from({ length: scheduleColumnWidth(grid) }, (_, i) => i);
}

export function isScheduleDateLabel(value: string): boolean {
  return DATE_LABEL_RE.test(value.trim());
}

export function scheduleDateLabels(grid: ScheduleGrid): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const row of grid.rows) {
    const label = (row[0] || '').trim();
    if (!isScheduleDateLabel(label) || seen.has(label)) continue;
    seen.add(label);
    labels.push(label);
  }
  return labels;
}

export function parseScheduleDateLabel(label: string): { month: number; day: number } | null {
  const match = DATE_LABEL_RE.exec(label.trim());
  if (!match) return null;
  return { month: Number(match[1]), day: Number(match[2]) };
}

/** Infer the calendar year for a 月日 label on a tab that can cross New Year. */
export function inferScheduleYear(month: number, today: HongKongClock = hongKongClock()): number {
  const todayMonth = Number(today.date.slice(5, 7));
  const todayYear = Number(today.date.slice(0, 4));
  if (month >= 10 && todayMonth <= 2) return todayYear - 1;
  if (month <= 2 && todayMonth >= 10) return todayYear + 1;
  return todayYear;
}

export function todayScheduleLabel(today: HongKongClock = hongKongClock()): string {
  const month = Number(today.date.slice(5, 7));
  const day = Number(today.date.slice(8, 10));
  return `${month}月${day}日`;
}

export function scheduleLabelIsoDate(
  label: string,
  today: HongKongClock = hongKongClock(),
): string | null {
  const parsed = parseScheduleDateLabel(label);
  if (!parsed) return null;
  const year = inferScheduleYear(parsed.month, today);
  return `${year}-${String(parsed.month).padStart(2, '0')}-${String(parsed.day).padStart(2, '0')}`;
}

/** Default view: Hong Kong today minus 2 days through today plus 10 days, inclusive. */
export function defaultScheduleWindow(today: HongKongClock = hongKongClock()): {
  start: string;
  end: string;
} {
  return {
    start: addCalendarDays(today.date, -DEFAULT_WINDOW_DAYS_BEFORE),
    end: addCalendarDays(today.date, DEFAULT_WINDOW_DAYS_AFTER),
  };
}

export function orderedIsoRange(startIso: string, endIso: string): { start: string; end: string } {
  return startIso <= endIso ? { start: startIso, end: endIso } : { start: endIso, end: startIso };
}

export function isDateLabelInIsoRange(
  label: string,
  startIso: string,
  endIso: string,
  today: HongKongClock = hongKongClock(),
): boolean {
  const iso = scheduleLabelIsoDate(label, today);
  if (!iso) return false;
  const range = orderedIsoRange(startIso, endIso);
  return iso >= range.start && iso <= range.end;
}

export function isDateLabelInDefaultWindow(
  label: string,
  today: HongKongClock = hongKongClock(),
): boolean {
  const window = defaultScheduleWindow(today);
  return isDateLabelInIsoRange(label, window.start, window.end, today);
}

/** Map sheet date labels such as 12月22日 onto an inclusive ISO range. */
export function scheduleLabelsToIsoRange(
  startLabel: string,
  endLabel: string,
  today: HongKongClock = hongKongClock(),
): { start: string; end: string } | null {
  const startIso = startLabel.trim() ? scheduleLabelIsoDate(startLabel, today) : null;
  const endIso = endLabel.trim() ? scheduleLabelIsoDate(endLabel, today) : null;
  if (!startIso && !endIso) return null;
  return orderedIsoRange(startIso || endIso!, endIso || startIso!);
}

export function isTodayScheduleRow(
  label: string,
  today: HongKongClock = hongKongClock(),
): boolean {
  const iso = scheduleLabelIsoDate(label, today);
  return iso === today.date;
}

export function formatScheduleWindowLabel(isoDate: string): string {
  const month = Number(isoDate.slice(5, 7));
  const day = Number(isoDate.slice(8, 10));
  return `${month}月${day}日`;
}

/**
 * Body-row indexes for an inclusive ISO date range. Includes undated note rows
 * that sit between the first and last in-range date, and note rows immediately
 * above the first in-range date.
 */
export function rangeWindowBodyIndexes(
  rows: string[][],
  startIso: string,
  endIso: string,
  today: HongKongClock = hongKongClock(),
): number[] {
  const range = orderedIsoRange(startIso, endIso);
  const inWindow = rows
    .map((row, index) => ({ index, label: (row[0] || '').trim() }))
    .filter((row) => isDateLabelInIsoRange(row.label, range.start, range.end, today));
  if (inWindow.length === 0) return [];

  const first = inWindow[0].index;
  const last = inWindow[inWindow.length - 1].index;
  let start = first;
  for (let i = first - 1; i >= 0; i--) {
    if (isScheduleDateLabel(rows[i][0] || '')) break;
    start = i;
  }

  const indexes: number[] = [];
  for (let i = start; i <= last; i++) {
    const label = (rows[i][0] || '').trim();
    if (isScheduleDateLabel(label) && !isDateLabelInIsoRange(label, range.start, range.end, today)) continue;
    indexes.push(i);
  }
  return indexes;
}

/**
 * Body-row indexes for the default window. Includes undated note rows that sit
 * between the first and last in-window date, and note rows immediately above
 * the first in-window date.
 */
export function defaultWindowBodyIndexes(
  rows: string[][],
  today: HongKongClock = hongKongClock(),
): number[] {
  const window = defaultScheduleWindow(today);
  return rangeWindowBodyIndexes(rows, window.start, window.end, today);
}

/** Body-row indexes for a user-chosen start/end pair of sheet date labels. */
export function scheduleLabelRangeBodyIndexes(
  rows: string[][],
  startLabel: string,
  endLabel: string,
  today: HongKongClock = hongKongClock(),
): number[] {
  const range = scheduleLabelsToIsoRange(startLabel, endLabel, today);
  if (!range) return [];
  return rangeWindowBodyIndexes(rows, range.start, range.end, today);
}

export function rowMatchesQuery(row: string[], query: string, columnIndexes?: number[]): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const cells = columnIndexes ? columnIndexes.map((index) => row[index] || '') : row;
  return cells.some((cell) => cell.toLowerCase().includes(needle));
}

/**
 * Keep matching rows. Choosing a date also keeps undated note rows immediately
 * above that day so weekly notes stay with it.
 * When columnIndexes is set, search only those columns so hidden sheet columns
 * cannot match a query the page is not showing.
 */
export function filterScheduleRows(
  rows: string[][],
  query: string,
  dateLabel: string,
  columnIndexes?: number[],
): string[][] {
  const q = query.trim();
  const date = dateLabel.trim();
  if (!q && !date) return rows;

  const keep = new Array(rows.length).fill(false);

  if (date) {
    for (let i = 0; i < rows.length; i++) {
      if ((rows[i][0] || '').trim() !== date) continue;
      if (q && !rowMatchesQuery(rows[i], q, columnIndexes)) continue;
      keep[i] = true;
      for (let j = i - 1; j >= 0; j--) {
        if (isScheduleDateLabel(rows[j][0] || '')) break;
        if (rowHasContent(rows[j])) keep[j] = true;
      }
    }
    return rows.filter((_, index) => keep[index]);
  }

  for (let i = 0; i < rows.length; i++) {
    if (rowMatchesQuery(rows[i], q, columnIndexes)) keep[i] = true;
  }
  return rows.filter((_, index) => keep[index]);
}

export function hiddenColumnSet(grid: ScheduleGrid): Set<number> {
  const hidden = grid.sheet?.hiddenColumns;
  if (!Array.isArray(hidden) || hidden.length === 0) return new Set();
  return new Set(hidden.filter((index) => Number.isInteger(index) && index >= 0));
}

export function visibleColumnIndexes(grid: ScheduleGrid): number[] {
  const width = scheduleColumnWidth(grid);
  const hidden = hiddenColumnSet(grid);
  const indexes: number[] = [];
  for (let i = 0; i < width; i++) {
    if (!hidden.has(i)) indexes.push(i);
  }
  return indexes;
}

export function coveringMerge(merges: ScheduleMerge[], row: number, col: number): ScheduleMerge | null {
  return (
    merges.find(
      (merge) =>
        row >= merge.row &&
        row < merge.row + merge.rowSpan &&
        col >= merge.col &&
        col < merge.col + merge.colSpan,
    ) ?? null
  );
}

/** First visible column inside a merge, so a merge that starts on a hidden column still renders. */
export function visibleMergeOriginCol(merge: ScheduleMerge, visibleColumns: number[]): number | null {
  for (const col of visibleColumns) {
    if (col >= merge.col && col < merge.col + merge.colSpan) return col;
  }
  return null;
}

export function visibleMergeColSpan(merge: ScheduleMerge, visibleColumns: number[]): number {
  return visibleColumns.filter((col) => col >= merge.col && col < merge.col + merge.colSpan).length;
}

export function mergeAt(
  merges: ScheduleMerge[],
  row: number,
  col: number,
): ScheduleMerge | null {
  return merges.find((merge) => merge.row === row && merge.col === col) ?? null;
}

export function isCoveredByMerge(merges: ScheduleMerge[], row: number, col: number): boolean {
  return merges.some(
    (merge) =>
      row >= merge.row &&
      row < merge.row + merge.rowSpan &&
      col >= merge.col &&
      col < merge.col + merge.colSpan &&
      !(row === merge.row && col === merge.col),
  );
}

function asScheduleText(value: unknown): string {
  if (value == null) return '';
  return String(value);
}

function normalizeSheetRuns(value: unknown, text: string): ScheduleTextRun[] | undefined {
  if (!Array.isArray(value) || value.length === 0) return undefined;
  const runs: ScheduleTextRun[] = [];
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined;
    const raw = item as Record<string, unknown>;
    const next: ScheduleTextRun = { text: asScheduleText(raw.text) };
    if (raw.bold === true) next.bold = true;
    if (typeof raw.fg === 'string' && raw.fg) next.fg = raw.fg;
    runs.push(next);
  }
  if (runs.map((run) => run.text).join('') !== text) return undefined;
  if (!runs.some((run) => run.bold || run.fg)) return undefined;
  return runs;
}

function normalizeSheetCell(value: unknown): ScheduleCell {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const cell = value as Record<string, unknown>;
    const next: ScheduleCell = { text: asScheduleText(cell.text) };
    if (typeof cell.bg === 'string' && cell.bg) next.bg = cell.bg;
    if (typeof cell.fg === 'string' && cell.fg) next.fg = cell.fg;
    if (cell.bold === true) next.bold = true;
    const runs = normalizeSheetRuns(cell.runs, next.text);
    if (runs) next.runs = runs;
    return next;
  }
  return { text: asScheduleText(value) };
}

function normalizeSheetLayout(value: unknown): ScheduleSheetLayout | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const sheet = value as Record<string, unknown>;
  if (!Array.isArray(sheet.table)) return undefined;
  const table = sheet.table.map((row) => (Array.isArray(row) ? row.map(normalizeSheetCell) : []));
  const columnWidths = Array.isArray(sheet.columnWidths)
    ? sheet.columnWidths.map((width) => {
        const parsed = Number(width);
        return Number.isFinite(parsed) && parsed > 0 ? parsed : 100;
      })
    : [];
  const hiddenColumns = Array.isArray(sheet.hiddenColumns)
    ? sheet.hiddenColumns.map(Number).filter((index) => Number.isInteger(index) && index >= 0)
    : [];
  const hiddenRows = Array.isArray(sheet.hiddenRows) ? sheet.hiddenRows.map(Boolean) : table.map(() => false);
  const merges = Array.isArray(sheet.merges)
    ? sheet.merges
        .map((merge) => {
          if (!merge || typeof merge !== 'object') return null;
          const item = merge as Record<string, unknown>;
          const row = Number(item.row);
          const col = Number(item.col);
          const rowSpan = Number(item.rowSpan);
          const colSpan = Number(item.colSpan);
          if (![row, col, rowSpan, colSpan].every((part) => Number.isFinite(part))) return null;
          return {
            row,
            col,
            rowSpan: Math.max(1, rowSpan),
            colSpan: Math.max(1, colSpan),
          };
        })
        .filter((merge): merge is ScheduleMerge => Boolean(merge))
    : [];
  return { columnWidths, hiddenColumns, hiddenRows, merges, table };
}

/** Accept a raw ScheduleGrid or `{ grid: ScheduleGrid }` upload body. */
export function unwrapScheduleUpload(input: unknown): unknown {
  if (!input || typeof input !== 'object') return input;
  const raw = input as Record<string, unknown>;
  if (raw.grid && typeof raw.grid === 'object' && !Array.isArray(raw.headers)) {
    return raw.grid;
  }
  return input;
}

/** Validate and coerce an uploaded schedule copy. Returns null when the payload is unusable. */
export function normalizeScheduleGrid(input: unknown): ScheduleGrid | null {
  const source = unwrapScheduleUpload(input);
  if (!source || typeof source !== 'object') return null;
  const raw = source as Record<string, unknown>;
  if (!Array.isArray(raw.headers) || !Array.isArray(raw.rows) || raw.headers.length === 0) {
    return null;
  }
  const grid: ScheduleGrid = {
    title: asScheduleText(raw.title),
    headers: raw.headers.map(asScheduleText),
    rows: raw.rows.map((row) => (Array.isArray(row) ? row.map(asScheduleText) : [])),
  };
  const sheet = normalizeSheetLayout(raw.sheet);
  if (sheet) grid.sheet = sheet;
  const hasBody = grid.rows.some((row) => row.some((cell) => cell.trim() !== ''));
  if (!hasBody && !grid.title.trim()) return null;
  return grid;
}

function canonicalSheet(sheet: ScheduleSheetLayout | undefined) {
  if (!sheet) return null;
  return {
    columnWidths: sheet.columnWidths,
    hiddenColumns: sheet.hiddenColumns,
    hiddenRows: sheet.hiddenRows,
    merges: sheet.merges,
    table: sheet.table.map((row) =>
      row.map((cell) => ({
        text: cell.text || '',
        ...(cell.bg ? { bg: cell.bg } : {}),
        ...(cell.fg ? { fg: cell.fg } : {}),
        ...(cell.bold ? { bold: true } : {}),
        ...(cell.runs?.length
          ? {
              runs: cell.runs.map((run) => ({
                text: run.text,
                ...(run.bold ? { bold: true } : {}),
                ...(run.fg ? { fg: run.fg } : {}),
              })),
            }
          : {}),
      })),
    ),
  };
}

/** Stable content key used to skip unchanged uploads. */
export function scheduleGridContentKey(grid: ScheduleGrid): string {
  return JSON.stringify({
    title: grid.title || '',
    headers: grid.headers,
    rows: grid.rows,
    sheet: canonicalSheet(grid.sheet),
  });
}

export function scheduleGridsEqual(left: ScheduleGrid, right: ScheduleGrid): boolean {
  return scheduleGridContentKey(left) === scheduleGridContentKey(right);
}

/** Admin upload stays available even when the live sheet and saved copies cannot be loaded. */
export function canShowScheduleUpload(opts: {
  role?: string | null;
  canUpload?: boolean;
}): boolean {
  return opts.canUpload === true || opts.role === 'admin';
}
