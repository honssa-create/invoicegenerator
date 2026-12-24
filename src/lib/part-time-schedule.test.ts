import { describe, expect, it } from 'vitest';
import {
  defaultScheduleWindow,
  defaultWindowBodyIndexes,
  filterScheduleRows,
  isTodayScheduleRow,
  parseCsv,
  parseScheduleGrid,
  parseSheetsGridPayload,
  scheduleDateLabels,
  snapshotSlotAt,
  todayScheduleLabel,
  visibleColumnIndexes,
} from './part-time-schedule';

const SAMPLE = [
  ['👩🏻‍💻🎀 12月工作表'],
  ['日期', '星期', 'AM', '', 'PM', '備註', '人手安排', '合共', '人手', 'Notes'],
  ['', '', 'CNY note'],
  ['9月27日', '日'],
  ['9月28日', '一', '回禮包裝', '', '燉燕窩', '嫻 10 - 3', '華 10-5:15'],
  ['12月10日', '四', 'AM work', '', 'PM1\n...\nPM2\n...', '草稿', '', 'AM 一共 153 樽', '華 10-6'],
  ['1月5日', '二', '#12449', '', '', '草稿', '', 'AM 一共 120 樽', '嫻 10-3'],
];

describe('snapshotSlotAt', () => {
  it('uses the 10:00 copy from 10:00 until 16:59 HKT', () => {
    expect(snapshotSlotAt(new Date('2026-12-24T02:00:00Z'))).toEqual({
      snapshotDate: '2026-12-24',
      slot: '10:00',
    });
    expect(snapshotSlotAt(new Date('2026-12-24T08:59:00Z'))).toEqual({
      snapshotDate: '2026-12-24',
      slot: '10:00',
    });
  });

  it('uses the 17:00 copy from 17:00 HKT', () => {
    expect(snapshotSlotAt(new Date('2026-12-24T09:00:00Z'))).toEqual({
      snapshotDate: '2026-12-24',
      slot: '17:00',
    });
  });

  it('keeps yesterday 17:00 before 10:00 HKT', () => {
    expect(snapshotSlotAt(new Date('2026-12-24T01:30:00Z'))).toEqual({
      snapshotDate: '2026-12-23',
      slot: '17:00',
    });
  });
});

describe('parseScheduleGrid', () => {
  it('reads the title, headers, PM1/PM2 text, and date rows', () => {
    const grid = parseScheduleGrid(SAMPLE);
    expect(grid.title).toContain('12月工作表');
    expect(grid.headers[0]).toBe('日期');
    expect(grid.headers[2]).toBe('AM');
    expect(grid.headers[4]).toBe('PM');
    expect(scheduleDateLabels(grid)).toEqual(['9月27日', '9月28日', '12月10日', '1月5日']);
    expect(grid.rows.some((row) => row[4].includes('PM1') && row[4].includes('PM2'))).toBe(true);
  });

  it('parses quoted CSV cells with commas and newlines', () => {
    const csv = '日期,星期,AM\n9月27日,日,"line 1, still\nline 2"\n';
    const rows = parseCsv(csv);
    expect(rows[1][2]).toBe('line 1, still\nline 2');
  });
});

describe('filterScheduleRows', () => {
  const grid = parseScheduleGrid(SAMPLE);

  it('keeps a past day and the note row above the first date when jumping', () => {
    const rows = filterScheduleRows(grid.rows, '', '9月27日');
    expect(rows.map((row) => row[0] || row[2])).toEqual(['CNY note', '9月27日']);
  });

  it('searches names and tasks across past and future days', () => {
    const rows = filterScheduleRows(grid.rows, '華', '');
    expect(rows.some((row) => row[0] === '9月28日')).toBe(true);
    expect(rows.some((row) => row[0] === '12月10日')).toBe(true);
  });
});

describe('visibleColumnIndexes', () => {
  it('keeps the sheet column order, including the spacer between AM and PM', () => {
    const grid = parseScheduleGrid(SAMPLE);
    const headers = visibleColumnIndexes(grid).map((index) => grid.headers[index]);
    expect(headers.slice(0, 5)).toEqual(['日期', '星期', 'AM', '', 'PM']);
    expect(headers).toContain('備註');
    expect(headers).toContain('人手安排');
    expect(headers).toContain('合共');
    expect(headers).toContain('人手');
    expect(headers).toContain('Notes');
  });
});

describe('parseSheetsGridPayload', () => {
  it('keeps title merge, header colors, and PM1/PM2 line breaks', () => {
    const grid = parseSheetsGridPayload({
      merges: [{ startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 8 }],
      data: [
        {
          columnMetadata: [{ pixelSize: 100 }, { pixelSize: 49 }],
          rowMetadata: [{}, {}],
          rowData: [
            {
              values: [
                {
                  formattedValue: '👩🏻‍💻🎀 12月工作表',
                  effectiveFormat: { textFormat: { bold: true } },
                },
              ],
            },
            {
              values: [
                {
                  formattedValue: '日期',
                  effectiveFormat: {
                    backgroundColor: { red: 1, green: 0.949, blue: 0.8 },
                    textFormat: { bold: true },
                  },
                },
                { formattedValue: '星期' },
                { formattedValue: 'AM' },
                { formattedValue: '' },
                { formattedValue: 'PM' },
              ],
            },
            {
              values: [
                { formattedValue: '12月10日' },
                { formattedValue: '四' },
                { formattedValue: 'AM work' },
                { formattedValue: '' },
                { formattedValue: 'PM1\n...\nPM2' },
              ],
            },
          ],
        },
      ],
    });
    expect(grid.title).toContain('12月工作表');
    expect(grid.sheet?.merges[0]).toEqual({ row: 0, col: 0, rowSpan: 1, colSpan: 8 });
    expect(grid.sheet?.table[1][0].bg).toBe('#fff2cc');
    expect(grid.rows[0][4]).toContain('PM1');
    expect(grid.rows[0][4]).toContain('PM2');
  });
});

describe('todayScheduleLabel', () => {
  it('formats the Hong Kong calendar day like the sheet', () => {
    expect(todayScheduleLabel({ date: '2026-12-24', hour: 12, minute: 0 })).toBe('12月24日');
  });
});

describe('default schedule window', () => {
  const today = { date: '2026-12-24', hour: 12, minute: 0 };
  const rows = [
    ['12月21日', '一'],
    ['12月22日', '二'],
    ['12月23日', '三'],
    ['12月24日', '四'],
    ['12月25日', '五'],
    ['1月3日', '日'],
    ['1月4日', '一'],
    ['', '', 'footer note'],
  ];

  it('runs from 2 days before today through 10 days after today in Hong Kong', () => {
    expect(defaultScheduleWindow(today)).toEqual({
      start: '2026-12-22',
      end: '2027-01-03',
    });
  });

  it('keeps only window dates, including the New Year crossover', () => {
    const kept = defaultWindowBodyIndexes(rows, today).map((index) => rows[index][0]);
    expect(kept).toEqual(['12月22日', '12月23日', '12月24日', '12月25日', '1月3日']);
    expect(kept).not.toContain('12月21日');
    expect(kept).not.toContain('1月4日');
  });

  it('marks only the Hong Kong calendar day as today', () => {
    expect(isTodayScheduleRow('12月24日', today)).toBe(true);
    expect(isTodayScheduleRow('12月23日', today)).toBe(false);
    expect(isTodayScheduleRow('12月25日', today)).toBe(false);
  });
});
