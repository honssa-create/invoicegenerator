'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import { formatMonthDay } from '@/lib/ops-updates';
import {
  formatWooShipMonthDay,
  formatWooShipShownText,
  latestReceiptDateChangesByOrder,
  receiptDateChangeForRow,
  visibleWooChanges,
  wooShipDateFilterActive,
  WOO_CHANGE_PREVIEW_DAYS,
  WOO_PROCESSING_BADGE_STYLE,
  type ShipChange,
  type WeddingShipDay,
  type WeddingShipRow,
  type WooShipDateField,
  type WooShipDay,
  type WooShipRow,
} from '@/lib/ship-dashboards';

const DASHBOARDS = [
  { href: '/ops-updates', label: '營運更新及異常' },
  { href: '/woo-ship', label: '網上訂單出貨' },
  { href: '/wedding-ship', label: '回禮訂單出貨' },
] as const;

export function ShipDashboardLinks({ current }: { current: '/woo-ship' | '/wedding-ship' }) {
  return (
    <div className="mb-4 flex flex-wrap gap-2">
      {DASHBOARDS.map((item) => {
        const active = item.href === current;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? 'page' : undefined}
            className={`rounded-full border px-3 py-1 text-sm font-medium ${
              active
                ? 'border-gray-900 bg-gray-900 text-white'
                : 'border-gray-300 bg-white text-gray-700 hover:border-gray-900'
            }`}
          >
            {item.label}
          </Link>
        );
      })}
    </div>
  );
}

function orderLink(href: string, label: string) {
  if (!href) return <span>{label}</span>;
  return (
    <Link href={href} className="font-medium text-gray-900 underline decoration-gray-300 underline-offset-2">
      {label}
    </Link>
  );
}

export function WooChangePanel({ changes, today }: { changes: ShipChange[]; today: string }) {
  const [expanded, setExpanded] = useState(false);
  const [showOlder, setShowOlder] = useState(false);
  const view = useMemo(
    () => visibleWooChanges(changes, today, { expanded, showOlder }),
    [changes, today, expanded, showOlder],
  );
  const groups = useMemo(() => {
    const byDate = new Map<string, ShipChange[]>();
    for (const change of view.visible) {
      const list = byDate.get(change.eventDate) || [];
      list.push(change);
      byDate.set(change.eventDate, list);
    }
    return Array.from(byDate.entries());
  }, [view.visible]);

  return (
    <section className="mb-4 rounded-xl border border-gray-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
        <div>
          <h2 className="text-base font-semibold text-gray-900">近期更新</h2>
          <p className="mt-0.5 text-sm text-gray-500">
            最近 {WOO_CHANGE_PREVIEW_DAYS} 日 · {view.recent.length} 項
            {view.older.length > 0 ? ` · 更早 ${view.older.length} 項` : ''}
          </p>
        </div>
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm font-medium text-gray-800 hover:border-gray-900"
        >
          {expanded ? '收起' : '展開'}
        </button>
      </div>
      {expanded && (
        <div className="border-t border-gray-100 px-4 py-3 sm:px-5">
          {view.recent.length === 0 ? (
            <p className="text-sm text-gray-500">最近 {WOO_CHANGE_PREVIEW_DAYS} 日沒有地址或日期更新。</p>
          ) : (
            <ChangeGroups groups={groups.filter(([date]) => view.recent.some((row) => row.eventDate === date))} />
          )}
          {view.older.length > 0 && (
            <div className="mt-3">
              <button
                type="button"
                aria-expanded={showOlder}
                onClick={() => setShowOlder((open) => !open)}
                className="text-sm font-medium text-gray-800 underline decoration-gray-300 underline-offset-2"
              >
                {showOlder ? '收起較早更新' : `顯示更早（${view.older.length}）`}
              </button>
              {showOlder && (
                <div className="mt-3">
                  <ChangeGroups groups={groups.filter(([date]) => view.older.some((row) => row.eventDate === date))} />
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function ChangeGroups({ groups }: { groups: [string, ShipChange[]][] }) {
  return (
    <div className="space-y-3">
      {groups.map(([date, rows]) => (
        <div key={date || 'undated'}>
          <p className="text-xs font-semibold text-gray-500">{date ? formatWooShipMonthDay(date) : '未有日期'}</p>
          <ul className="mt-1 space-y-1">
            {rows.map((row) => (
              <li key={row.id} className="text-sm text-gray-800">
                <span
                  className="mr-2 inline-flex rounded px-1.5 py-0.5 text-xs font-bold text-white"
                  style={{ backgroundColor: row.kind === 'address' ? '#1565C0' : '#0F766E' }}
                >
                  {row.tag}
                </span>
                {orderLink(row.localUrl, `#${row.orderNumber || '—'} ${row.customerName || ''}`.trim())}
                <span className="text-gray-700"> {formatWooShipShownText(row.headline)}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function wooAdminLink(url: string, orderNumber: string) {
  if (!url) return <span className="text-gray-400">—</span>;
  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-brand-700 hover:underline"
      aria-label={`在 Woo 後台開啟 #${orderNumber}`}
    >
      開啟
    </a>
  );
}

const WOO_SHIP_COLS = [
  { label: '寄出日期', width: '15%' },
  { label: '收貨日期', width: '26%' },
  { label: '單號', width: '9%' },
  { label: '客人', width: '12%' },
  { label: '狀態', width: '9%' },
  { label: '送貨地址', width: '21%' },
  { label: 'Woo後台', width: '8%', admin: true },
] as const;

export function WooShipDateFilterBar({
  field,
  from,
  to,
  today,
  onField,
  onFrom,
  onTo,
  onClear,
}: {
  field: WooShipDateField;
  from: string;
  to: string;
  today: string;
  onField: (field: WooShipDateField) => void;
  onFrom: (value: string) => void;
  onTo: (value: string) => void;
  onClear: () => void;
}) {
  const active = wooShipDateFilterActive({ field, from, to });
  const todayActive = active && from === today && (to === today || to === '');
  return (
    <div className="woo-ship-no-print flex flex-wrap items-center gap-2" role="group" aria-label="出貨日期篩選">
      <span className="text-sm font-medium text-gray-600">篩選</span>
      {([
        ['ship', '寄出日期'],
        ['receipt', '收貨日期'],
      ] as const).map(([value, label]) => {
        const selected = field === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            onClick={() => onField(value)}
            className={`rounded-full border px-3 py-1 text-sm font-medium ${
              selected ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700'
            }`}
          >
            {label}
          </button>
        );
      })}
      <button
        type="button"
        aria-pressed={todayActive}
        onClick={() => {
          if (todayActive) onClear();
          else {
            onFrom(today);
            onTo(today);
          }
        }}
        className={`rounded-full border px-3 py-1 text-sm font-medium ${
          todayActive ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700'
        }`}
      >
        今日
      </button>
      <label className="inline-flex items-center gap-1 text-sm text-gray-600">
        <span className="sr-only">由</span>
        <input
          type="date"
          value={from}
          onChange={(event) => onFrom(event.target.value)}
          className="rounded-lg border border-gray-300 px-2 py-1 text-sm outline-none focus:border-gray-900"
          aria-label="日期由"
        />
      </label>
      <span className="text-sm text-gray-400">至</span>
      <label className="inline-flex items-center gap-1 text-sm text-gray-600">
        <span className="sr-only">至</span>
        <input
          type="date"
          value={to}
          min={from || undefined}
          onChange={(event) => onTo(event.target.value)}
          className="rounded-lg border border-gray-300 px-2 py-1 text-sm outline-none focus:border-gray-900"
          aria-label="日期至"
        />
      </label>
      {active && (
        <button
          type="button"
          onClick={onClear}
          className="rounded-full border border-gray-300 px-2 py-0.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
          aria-label="清除日期篩選"
        >
          清除
        </button>
      )}
    </div>
  );
}

function addressCell(address: string) {
  const text = address.trim();
  if (!text) return <span className="text-gray-400">—</span>;
  return (
    <span className="line-clamp-2 max-w-xs" title={text}>
      {text}
    </span>
  );
}

export function WooShipTable({
  days,
  undated,
  changes = [],
  emptyLabel = '沒有處理中的網上訂單。',
}: {
  days: WooShipDay[];
  undated: WooShipRow[];
  changes?: ShipChange[];
  emptyLabel?: string;
}) {
  const dateChanges = useMemo(() => latestReceiptDateChangesByOrder(changes), [changes]);
  const sections = [
    ...days.map((day) => ({ key: day.date, heading: day.heading, rows: day.rows })),
    ...(undated.length
      ? [{ key: 'undated', heading: `未有收貨日期（${undated.length}單）`, rows: undated }]
      : []),
  ];
  if (!sections.length) {
    return <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">{emptyLabel}</p>;
  }
  return (
    <div className="woo-ship-table-scroll overflow-x-auto">
      <table className="woo-ship-table w-full table-fixed text-sm" data-woo-ship-table="aligned">
        <colgroup>
          {WOO_SHIP_COLS.map((col) => (
            <col
              key={col.label}
              style={{ width: col.width }}
              className={'admin' in col && col.admin ? 'woo-ship-admin-col' : undefined}
            />
          ))}
        </colgroup>
        <thead>
          <tr className="text-left text-xs font-medium text-gray-500">
            {WOO_SHIP_COLS.map((col) => (
              <th
                key={col.label}
                className={`px-3 py-2 ${col.label === '寄出日期' ? 'pl-4 sm:pl-5' : ''} ${
                  'admin' in col && col.admin ? 'woo-ship-admin-col pr-4 print:hidden sm:pr-5' : ''
                }`}
              >
                {col.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sections.map((section) => (
            <SectionRows key={section.key} section={section} dateChanges={dateChanges} />
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SectionRows({
  section,
  dateChanges,
}: {
  section: { key: string; heading: string; rows: WooShipRow[] };
  dateChanges: ReturnType<typeof latestReceiptDateChangesByOrder>;
}) {
  return (
    <>
      <tr className="bg-gray-50" data-ship-section={section.key}>
        <td colSpan={WOO_SHIP_COLS.length} className="px-4 py-2 text-sm font-semibold text-gray-800 sm:px-5">
          {section.heading}
        </td>
      </tr>
      {section.rows.map((row) => {
        const mark = receiptDateChangeForRow(row, dateChanges);
        return (
          <tr
            key={row.orderId}
            data-receipt-date-change={mark ? mark.changeId : undefined}
            className={`border-t border-gray-100 ${mark ? 'bg-red-50' : ''}`}
          >
            <td className="whitespace-nowrap px-4 py-2 font-medium text-gray-900 sm:px-5">
              {row.shipDate ? formatWooShipMonthDay(row.shipDate) : '—'}
            </td>
            <td className="px-3 py-2">
              <div className="whitespace-nowrap">{row.receiptDate ? formatWooShipMonthDay(row.receiptDate) : '—'}</div>
              {mark && (
                <div
                  className="mt-1 flex max-w-full flex-wrap items-center gap-1 rounded bg-white px-1.5 py-0.5 text-xs"
                  title={mark.eventDate ? `${formatWooShipMonthDay(mark.eventDate)} 改收貨日期` : '改收貨日期'}
                >
                  <span className="font-bold" style={{ color: '#c00' }}>
                    改收貨日期
                  </span>
                  <span className="text-gray-400 line-through">
                    {mark.fromDate ? formatWooShipMonthDay(mark.fromDate) : '空白'}
                  </span>
                  <span aria-hidden>→</span>
                  <span className="font-bold" style={{ color: '#c00' }}>
                    {mark.toDate ? formatWooShipMonthDay(mark.toDate) : '空白'}
                  </span>
                </div>
              )}
            </td>
            <td className="whitespace-nowrap px-3 py-2">{orderLink(row.localUrl, `#${row.orderNumber}`)}</td>
            <td className="px-3 py-2" title={row.name}>
              {row.name}
            </td>
            <td className="whitespace-nowrap px-3 py-2">
              <span
                className="rounded px-2 py-0.5 text-xs font-bold"
                style={WOO_PROCESSING_BADGE_STYLE}
                data-status="processing"
              >
                {row.statusLabel}
              </span>
            </td>
            <td className="px-3 py-2 text-gray-700">{addressCell(row.address)}</td>
            <td className="woo-ship-admin-col whitespace-nowrap px-3 py-2 pr-4 print:hidden sm:pr-5">
              {wooAdminLink(row.sourceUrl, row.orderNumber)}
            </td>
          </tr>
        );
      })}
    </>
  );
}

export function WeddingShipTable({ days, undated }: { days: WeddingShipDay[]; undated: WeddingShipRow[] }) {
  const sections = [
    ...days.map((day) => ({ key: day.date, heading: day.heading, rows: day.rows })),
    ...(undated.length
      ? [{ key: 'undated', heading: `未有收貨日期（${undated.length}單）`, rows: undated }]
      : []),
  ];
  if (!sections.length) {
    return <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">沒有待寄出的回禮訂單。</p>;
  }
  return (
    <div className="divide-y divide-gray-100">
      {sections.map((section) => (
        <div key={section.key}>
          <h3 className="bg-gray-50 px-4 py-2 text-sm font-semibold text-gray-800 sm:px-5">{section.heading}</h3>
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="text-left text-xs font-medium text-gray-500">
                  <th className="px-4 py-2 sm:px-5">收貨日期</th>
                  <th className="px-3 py-2">單號</th>
                  <th className="px-3 py-2">客人</th>
                  <th className="px-3 py-2">狀態</th>
                  <th className="px-3 py-2">送貨地址</th>
                  <th className="px-3 py-2 pr-4 sm:pr-5">對照</th>
                </tr>
              </thead>
              <tbody>
                {section.rows.map((row) => (
                  <tr key={row.orderId} className="border-t border-gray-100 align-top">
                    <td className="whitespace-nowrap px-4 py-2 font-medium text-gray-900 sm:px-5">
                      {row.receiptDate ? formatMonthDay(row.receiptDate) : '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{orderLink(row.localUrl, `#${row.orderNumber}`)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{row.name}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-gray-700">{row.status}</td>
                    <td className="px-3 py-2 text-gray-700">{addressCell(row.address)}</td>
                    <td className="px-3 py-2 pr-4 sm:pr-5">
                      {row.consistent ? (
                        <span className="text-xs font-medium text-green-700">一致</span>
                      ) : (
                        <div>
                          <span className="inline-flex rounded bg-red-50 px-2 py-0.5 text-xs font-bold" style={{ color: '#c00' }}>
                            資料不符
                          </span>
                          <ul className="mt-1 space-y-0.5 text-xs" style={{ color: '#c00' }}>
                            {row.mismatches.map((item) => (
                              <li key={item.code}>{item.reason}</li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ))}
    </div>
  );
}
