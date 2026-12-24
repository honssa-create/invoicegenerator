import { describe, expect, it } from 'vitest';
import {
  defaultScheduleWindow,
  defaultWindowBodyIndexes,
  filterScheduleRows,
  isTodayScheduleRow,
  normalizeScheduleGrid,
  parseCsv,
  parseScheduleGrid,
  canShowScheduleUpload,
  parseSheetsGridPayload,
  scheduleRunsFromTextFormatRuns,
  scheduleDateLabels,
  scheduleGridsEqual,
  scheduleLabelRangeBodyIndexes,
  snapshotSlotAt,
  todayScheduleLabel,
  visibleColumnIndexes,
  visibleMergeColSpan,
  visibleMergeOriginCol,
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

  it('does not match search text that only exists in hidden columns', () => {
    const rows = [
      ['12月22日', '二', '回禮包裝', '', '燉燕窩', '嫻 10-3', '華 10-5', '12', '華 10-6', ''],
      ['12月23日', '三', '包裝', '', '燉燕窩', '', '', '8', '嫻 10-3', ''],
    ];
    const visible = [0, 1, 2, 3, 4, 7, 8, 9];
    const matched = filterScheduleRows(rows, '嫻', '', visible);
    expect(matched.map((row) => row[0])).toEqual(['12月23日']);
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

  it('hides sheet columns marked hidden, leaving one 人手 column', () => {
    const grid = normalizeScheduleGrid({
      title: '12月工作表',
      headers: ['日期', '星期', 'AM', '', 'PM', '📝 備註', '🧑‍🤝‍🧑 人手安排', '合共', '人手', 'Notes'],
      rows: [['12月24日', '四', 'AM work', '', 'PM work', 'hidden note', 'hidden staff', '3', '華 10-6', 'ok']],
      sheet: {
        columnWidths: [100, 49, 411, 36, 448, 96, 120, 285, 145, 322],
        hiddenColumns: [5, 6],
        hiddenRows: [false, false, false],
        merges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 8 }],
        table: [
          [{ text: '12月工作表' }],
          [{ text: '日期' }, { text: '星期' }, { text: 'AM' }, { text: '' }, { text: 'PM' }, { text: '📝 備註' }, { text: '🧑‍🤝‍🧑 人手安排' }, { text: '合共' }, { text: '人手' }, { text: 'Notes' }],
          [{ text: '12月24日' }],
        ],
      },
    })!;
    const headers = visibleColumnIndexes(grid).map((index) => grid.headers[index]);
    expect(headers).toEqual(['日期', '星期', 'AM', '', 'PM', '合共', '人手', 'Notes']);
    expect(headers.filter((header) => header.includes('人手'))).toEqual(['人手']);
    expect(headers).not.toContain('📝 備註');
    expect(headers).not.toContain('🧑‍🤝‍🧑 人手安排');
  });

  it('still shows every column on older copies that have no hiddenColumns', () => {
    const grid = normalizeScheduleGrid({
      title: '12月工作表',
      headers: ['日期', '星期', 'AM', '', 'PM', '備註', '人手安排', '合共', '人手', 'Notes'],
      rows: [['12月24日', '四']],
      sheet: {
        columnWidths: [100, 49, 411, 36, 448, 96, 120, 285, 145, 322],
        hiddenRows: [false, false, false],
        merges: [],
        table: [[{ text: '12月工作表' }], [{ text: '日期' }], [{ text: '12月24日' }]],
      },
    })!;
    expect(grid.sheet?.hiddenColumns).toEqual([]);
    expect(visibleColumnIndexes(grid)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('shrinks a title merge so hidden columns do not break the span', () => {
    const visible = [0, 1, 2, 3, 4, 7, 8, 9];
    const titleMerge = { row: 0, col: 0, rowSpan: 1, colSpan: 8 };
    expect(visibleMergeOriginCol(titleMerge, visible)).toBe(0);
    expect(visibleMergeColSpan(titleMerge, visible)).toBe(6);
    const mergeStartingOnHidden = { row: 2, col: 5, rowSpan: 1, colSpan: 3 };
    expect(visibleMergeOriginCol(mergeStartingOnHidden, visible)).toBe(7);
    expect(visibleMergeColSpan(mergeStartingOnHidden, visible)).toBe(1);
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

  it('keeps partial bold from textFormatRuns while the rest of the cell stays normal', () => {
    const text = 'AM　一共 143 樽\n45g　紅棗 58';
    const grid = parseSheetsGridPayload({
      data: [
        {
          rowData: [
            { values: [{ formattedValue: '日期' }] },
            {
              values: [
                { formattedValue: '12月22日' },
                { formattedValue: '二' },
                { formattedValue: '' },
                { formattedValue: '' },
                { formattedValue: '' },
                { formattedValue: '' },
                { formattedValue: '' },
                {
                  formattedValue: text,
                  effectiveFormat: { textFormat: { bold: false } },
                  textFormatRuns: [
                    { format: { bold: true } },
                    { startIndex: 11, format: { bold: false } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    });
    const cell = grid.sheet?.table[1][7];
    expect(cell?.bold).toBeUndefined();
    expect(cell?.runs).toEqual([
      { text: 'AM　一共 143 樽', bold: true },
      { text: '\n45g　紅棗 58' },
    ]);
  });
});

describe('scheduleRunsFromTextFormatRuns', () => {
  it('bolds PM1 and PM2 labels and leaves the order lines normal', () => {
    const text = 'PM1\n#12178 - 桂花 x70 (45g)\n-\nPM2\n#12178 - 紅棗 x70 (45g)';
    const runs = scheduleRunsFromTextFormatRuns(text, false, undefined, [
      { format: { bold: true } },
      { startIndex: 3, format: {} },
      { startIndex: text.indexOf('PM2'), format: { bold: true } },
      { startIndex: text.indexOf('PM2') + 3, format: {} },
    ]);
    expect(runs?.filter((run) => run.bold).map((run) => run.text)).toEqual(['PM1', 'PM2']);
    expect(runs?.map((run) => run.text).join('')).toBe(text);
  });

  it('returns undefined when every run matches the whole-cell bold flag', () => {
    expect(
      scheduleRunsFromTextFormatRuns('日期', true, undefined, [{ format: { bold: true } }]),
    ).toBeUndefined();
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

describe('chosen date range', () => {
  const today = { date: '2026-12-24', hour: 12, minute: 0 };
  const rows = [
    ['', '', 'week note'],
    ['12月21日', '一'],
    ['12月22日', '二'],
    ['12月23日', '三'],
    ['', '', 'mid note'],
    ['12月24日', '四'],
    ['12月25日', '五'],
    ['1月3日', '日'],
    ['1月4日', '一'],
  ];

  it('keeps only the sheet days inside the chosen start and end labels', () => {
    const kept = scheduleLabelRangeBodyIndexes(rows, '12月22日', '12月25日', today).map((index) => rows[index][0] || rows[index][2]);
    expect(kept).toEqual(['12月22日', '12月23日', 'mid note', '12月24日', '12月25日']);
    expect(kept).not.toContain('12月21日');
    expect(kept).not.toContain('1月3日');
    expect(kept).not.toContain('week note');
  });

  it('accepts the range in either order and a single chosen day', () => {
    expect(scheduleLabelRangeBodyIndexes(rows, '12月25日', '12月23日', today).map((index) => rows[index][0])).toEqual([
      '12月23日',
      '',
      '12月24日',
      '12月25日',
    ]);
    expect(scheduleLabelRangeBodyIndexes(rows, '12月24日', '', today).map((index) => rows[index][0] || rows[index][2])).toEqual([
      'mid note',
      '12月24日',
    ]);
  });

  it('keeps a New Year range using the same year inference as the default window', () => {
    const kept = scheduleLabelRangeBodyIndexes(rows, '12月25日', '1月3日', today).map((index) => rows[index][0]);
    expect(kept).toEqual(['12月25日', '1月3日']);
  });
});

describe('normalizeScheduleGrid', () => {
  const uploaded = {
    title: '👩🏻‍💻🎀 12月工作表',
    headers: ['日期', '星期', 'AM', '', 'PM', '備註', '人手安排', '合共', '人手', 'Notes'],
    rows: [
      ['', '', 'CNY note'],
      ['12月1日', '二', 'December work'],
      ['12月24日', '四', 'Today work'],
      ['1月5日', '二', 'January work'],
    ],
    sheet: {
      columnWidths: [100, 49, 411, 36, 448, 96, 120, 285, 145, 322],
      hiddenColumns: [5, 6],
      hiddenRows: [false, false, false, false],
      merges: [{ row: 0, col: 0, rowSpan: 1, colSpan: 8 }],
      table: [
        [{ text: '👩🏻‍💻🎀 12月工作表', bold: true }],
        [{ text: '日期', bg: '#fff2cc', bold: true }],
        [{ text: '12月1日' }],
        [{ text: '12月24日' }],
      ],
    },
  };

  it('stores a ScheduleGrid copy as-is, including December dates and sheet layout', () => {
    const grid = normalizeScheduleGrid(uploaded);
    expect(grid?.title).toContain('12月工作表');
    expect(scheduleDateLabels(grid!)).toEqual(['12月1日', '12月24日', '1月5日']);
    expect(grid?.sheet?.columnWidths[2]).toBe(411);
    expect(grid?.sheet?.hiddenColumns).toEqual([5, 6]);
    expect(grid?.sheet?.merges[0]).toEqual({ row: 0, col: 0, rowSpan: 1, colSpan: 8 });
    expect(grid?.sheet?.table[0][0].bold).toBe(true);
    expect(grid?.sheet?.table[0][0].runs).toBeUndefined();
    expect(visibleColumnIndexes(grid!).map((index) => grid!.headers[index])).toEqual([
      '日期',
      '星期',
      'AM',
      '',
      'PM',
      '合共',
      '人手',
      'Notes',
    ]);
  });

  it('keeps partial bold runs on upload and ignores runs that do not match the cell text', () => {
    const text = 'PM1\n存貨75g桂花 52\n\nPM2\n待確認';
    const grid = normalizeScheduleGrid({
      ...uploaded,
      sheet: {
        ...uploaded.sheet,
        table: [
          [{ text: '👩🏻‍💻🎀 12月工作表', bold: true }],
          [{ text: '日期', bg: '#fff2cc', bold: true }],
          [
            { text: '12月1日' },
            { text: '二' },
            { text: '' },
            { text: '' },
            {
              text,
              runs: [
                { text: 'PM1', bold: true },
                { text: '\n存貨75g桂花 52\n\n' },
                { text: 'PM2', bold: true },
                { text: '\n待確認', bold: true, fg: '#cc4125' },
              ],
            },
          ],
          [
            { text: '12月24日' },
            { text: '四' },
            { text: '' },
            { text: '' },
            {
              text: 'PM work',
              runs: [{ text: 'mismatch', bold: true }],
            },
          ],
        ],
      },
    });
    expect(grid?.sheet?.table[2][4].runs?.map((run) => run.text).join('')).toBe(text);
    expect(grid?.sheet?.table[2][4].runs?.some((run) => run.text.includes('待確認') && run.bold)).toBe(true);
    expect(grid?.sheet?.table[3][4].runs).toBeUndefined();
    expect(grid?.sheet?.table[3][4].text).toBe('PM work');
  });

  it('treats a copy that adds partial bold as changed content', () => {
    const first = normalizeScheduleGrid(uploaded)!;
    const withRuns = normalizeScheduleGrid({
      ...uploaded,
      sheet: {
        ...uploaded.sheet,
        table: [
          [{ text: '👩🏻‍💻🎀 12月工作表', bold: true }],
          [{ text: '日期', bg: '#fff2cc', bold: true }],
          [
            {
              text: '12月1日',
              runs: [
                { text: '12月', bold: true },
                { text: '1日' },
              ],
            },
          ],
          [{ text: '12月24日' }],
        ],
      },
    })!;
    expect(scheduleGridsEqual(first, withRuns)).toBe(false);
  });

  it('accepts a wrapped { grid } upload body', () => {
    const grid = normalizeScheduleGrid({ grid: uploaded });
    expect(grid?.rows[1][0]).toBe('12月1日');
  });

  it('treats identical copies as unchanged and notices a content edit', () => {
    const first = normalizeScheduleGrid(uploaded)!;
    const same = normalizeScheduleGrid({ ...uploaded, title: uploaded.title })!;
    const changed = normalizeScheduleGrid({
      ...uploaded,
      rows: [...uploaded.rows, ['1月6日', '三', 'New day']],
    })!;
    expect(scheduleGridsEqual(first, same)).toBe(true);
    expect(scheduleGridsEqual(first, changed)).toBe(false);
  });

  it('keeps December dates in the default Hong Kong window and reachable by jump', () => {
    const grid = normalizeScheduleGrid(uploaded)!;
    const today = { date: '2026-12-24', hour: 12, minute: 0 };
    const windowLabels = defaultWindowBodyIndexes(grid.rows, today).map((index) => grid.rows[index][0]);
    expect(windowLabels).toContain('12月24日');
    expect(scheduleDateLabels(grid)).toContain('12月1日');
    expect(filterScheduleRows(grid.rows, '', '12月1日').some((row) => row[0] === '12月1日')).toBe(true);
  });
});

describe('canShowScheduleUpload', () => {
  it('shows the upload control for an admin even when the schedule failed to load', () => {
    expect(canShowScheduleUpload({ role: 'admin' })).toBe(true);
    expect(canShowScheduleUpload({ role: 'admin', canUpload: false })).toBe(true);
    expect(canShowScheduleUpload({ canUpload: true })).toBe(true);
  });

  it('hides the upload control from non-admins', () => {
    expect(canShowScheduleUpload({ role: 'operator' })).toBe(false);
    expect(canShowScheduleUpload({ role: 'accountant', canUpload: false })).toBe(false);
    expect(canShowScheduleUpload({})).toBe(false);
  });
});
