'use client';

import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import Link from 'next/link';
import AppLayout from '@/components/AppLayout';
import { useAuth } from '@/components/AuthProvider';
import {
  OPS_ONLINE_STATUS_DEFAULT,
  OPS_ONLINE_STATUS_OPTIONS,
  formatGiftUpdateDetail,
  isGiftChangeTag,
  scopeOpsDashboard,
  type OpsBoardFilter,
  type OpsBoardRow,
  type OpsOnlineStatusFilter,
  type OpsPageModel,
  type OpsTone,
  type OpsWooRow,
} from '@/lib/ops-updates';

type RescheduleEntry = { id: number; line: string; createdAt: string };

const FILTERS: { id: OpsBoardFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'gift', label: '回禮訂單' },
  { id: 'woo', label: '網上訂單' },
];

const WEEKDAYS = ['一', '二', '三', '四', '五', '六', '日'];

function toneStyle(tone: OpsTone): CSSProperties | undefined {
  if (tone === 'today' || tone === 'tomorrow') {
    return { color: '#E67E22', fontWeight: 700, textDecoration: 'underline' };
  }
  if (tone === 'overdue') {
    return { color: '#c00', fontWeight: 700, textDecoration: 'underline' };
  }
  if (tone === 'change') return { color: '#c00', fontWeight: 700 };
  return undefined;
}

function SourceLink({ href, label }: { href: string; label: string }) {
  if (!href) return <span className="text-gray-400">未有連結</span>;
  const external = /^https?:\/\//i.test(href);
  if (!external) {
    return (
      <Link href={href} className="font-medium text-brand-700 hover:underline">
        {label}
      </Link>
    );
  }
  return (
    <a href={href} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
      {label}
    </a>
  );
}

function shiftMonth(year: number, month: number, delta: number): string {
  const date = new Date(Date.UTC(year, month - 1 + delta, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export default function OpsUpdatesPage() {
  const { isSectionReadOnly } = useAuth();
  const readOnly = isSectionReadOnly('orders');
  const [page, setPage] = useState<OpsPageModel | null>(null);
  const [log, setLog] = useState<RescheduleEntry[]>([]);
  const [month, setMonth] = useState('');
  const [filter, setFilter] = useState<OpsBoardFilter>('all');
  const [onlineStatus, setOnlineStatus] = useState<OpsOnlineStatusFilter>(OPS_ONLINE_STATUS_DEFAULT);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');
  const [savingId, setSavingId] = useState<number | null>(null);

  const load = useCallback(async (monthValue: string) => {
    setError('');
    const qs = monthValue ? `?month=${encodeURIComponent(monthValue)}` : '';
    const res = await fetch(`/api/orders/ops-updates${qs}`);
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '無法載入');
    setPage(data.page);
    setLog(data.rescheduleLog || []);
    if (!monthValue && data.page?.calendar) {
      const { year, month: m } = data.page.calendar;
      setMonth(`${year}-${String(m).padStart(2, '0')}`);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load(month)
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '無法載入');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [load, month]);

  const scoped = useMemo(() => {
    if (!page) return null;
    return scopeOpsDashboard(page, filter, onlineStatus);
  }, [page, filter, onlineStatus]);
  const onlineBoard = scoped?.onlineBoard || [];
  const giftDays = scoped?.giftDays || [];

  async function syncNow() {
    setSyncing(true);
    setSyncNote('');
    setError('');
    try {
      const res = await fetch('/api/orders/ops-updates/sync', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '同步失敗');
      if (data.ok === false) {
        setSyncNote('');
      } else {
        const errors = (data.results || []).flatMap((row: { errors?: string[] }) => row.errors || []);
        setSyncNote(errors.length ? errors.slice(0, 3).join(' ') : '已從 nestiee / ClickUp 更新訂單。');
      }
      await load(month);
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步失敗');
    } finally {
      setSyncing(false);
    }
  }

  async function reschedule(order: OpsWooRow, targetShipDate: string) {
    if (!targetShipDate || targetShipDate === order.targetShipDate) return;
    setSavingId(order.orderId);
    setError('');
    try {
      const res = await fetch('/api/orders/ops-updates/reschedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.orderId, targetShipDate }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '改期失敗');
      await load(month);
    } catch (err) {
      setError(err instanceof Error ? err.message : '改期失敗');
    } finally {
      setSavingId(null);
    }
  }

  const configured = Boolean(page?.nestieeConfigured || page?.clickupConfigured);
  const monthLabel = page ? `${page.calendar.year}年${page.calendar.month}月` : '';

  return (
    <AppLayout>
      <div className="page-header">
        <div>
          <h1 className="page-title">營運更新及異常</h1>
          <p className="mt-1 text-sm text-gray-500">回禮更新與網上訂單出貨。狀態跟 nestiee 同步，不會寫回網店。</p>
        </div>
        {!readOnly && (
          <div className="page-actions">
            <button
              type="button"
              onClick={syncNow}
              disabled={syncing}
              className="btn bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
            >
              {syncing ? '更新中…' : '更新訂單狀態'}
            </button>
          </div>
        )}
      </div>

      <div
        className="mb-6 inline-flex rounded-lg border border-gray-300 bg-white p-1 text-sm shadow-sm"
        role="tablist"
        aria-label="全部 / 回禮訂單 / 網上訂單"
      >
        {FILTERS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={filter === item.id}
            onClick={() => setFilter(item.id)}
            className={`rounded-md px-4 py-2 ${filter === item.id ? 'bg-gray-900 text-white' : 'text-gray-700 hover:bg-gray-50'}`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {scoped?.showWooSections && (
        <label className="mb-6 flex flex-wrap items-center gap-2 text-sm text-gray-700">
          網上訂單狀態
          <select
            aria-label="網上訂單狀態"
            className="rounded-md border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
            value={onlineStatus}
            onChange={(event) => setOnlineStatus(event.target.value as OpsOnlineStatusFilter)}
          >
            <option value="all">全部</option>
            {OPS_ONLINE_STATUS_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      )}

      <section className="mb-6 rounded-xl border border-red-200 bg-white shadow-sm">
        <div className="border-b border-red-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-bold" style={{ color: '#c00' }}>
            異常
          </h2>
        </div>
        {loading && !page ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">載入中…</p>
        ) : scoped && scoped.anomalies.length > 0 ? (
          <ul className="divide-y divide-gray-100">
            {scoped.anomalies.map((row) => (
              <li key={row.orderId} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[7rem_10rem_1fr_auto] sm:items-center sm:px-5">
                <span className="font-mono font-semibold text-gray-900">#{row.orderNumber}</span>
                <span className="text-gray-800">{row.name}</span>
                <span style={{ color: '#c00', fontWeight: 700 }}>{row.reason}</span>
                <span className="flex gap-3">
                  <SourceLink href={row.sourceUrl} label="Woo" />
                  <SourceLink href={row.localUrl} label="訂單" />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="px-4 py-6 text-sm text-gray-600 sm:px-5">
            <p className="font-medium text-gray-800">目前沒有異常。</p>
            {scoped?.explainWooAnomaly && (
              <p className="mt-1">
                網上訂單已有運單，但 Woo 狀態未更新為已寄出或已完成時，會列在這裡。
                {page && !page.waybillSyncSeen ? ' 運單會在下次 nestiee 同步時從 Woo 訂單讀入。' : ''}
              </p>
            )}
          </div>
        )}
      </section>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {syncNote && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{syncNote}</div>
      )}

      {page && !configured && (
        <div className="mb-6 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
          尚未設定即時同步。頁面仍顯示已儲存的訂單；要從 nestiee.com.hk 或 ClickUp 更新狀態，請到{' '}
          <Link href="/settings" className="font-medium underline">
            設定 → 整合
          </Link>
          。不會新增任何憑證。
        </div>
      )}

      {filter !== 'gift' && (
      <section className="mb-6 rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">更新一覽</h2>
          {scoped && filter !== 'all' && (
            <p className="mt-1 text-sm text-gray-600">
              {scoped.summaryParts.map((part, index) => (
                <span key={part.label}>
                  {index > 0 ? ' · ' : ''}
                  {part.label} <strong>{part.value}</strong> {part.unit}
                </span>
              ))}
            </p>
          )}
          {filter === 'all' && scoped && (
            <p className="mt-1 text-sm text-gray-600">
              今日要寄 <strong>{scoped.summaryParts.find((part) => part.label === '今日要寄')?.value ?? 0}</strong> 單 · 明日要寄{' '}
              <strong>{scoped.summaryParts.find((part) => part.label === '明日要寄')?.value ?? 0}</strong> 單 · 異常{' '}
              <strong>{scoped.summaryParts.find((part) => part.label === '異常')?.value ?? 0}</strong> 單
            </p>
          )}
        </div>
        {onlineBoard.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">這個範圍暫無網上訂單更新。</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            <li className="hidden grid-cols-[6.5rem_9rem_6.5rem_5.5rem_1fr_4.5rem] gap-3 px-5 py-2 text-xs font-medium uppercase tracking-wide text-gray-400 sm:grid">
              <span>單號</span>
              <span>名</span>
              <span>日期</span>
              <span>分類</span>
              <span>重點</span>
              <span>來源</span>
            </li>
            {onlineBoard.map((row) => (
              <BoardLine key={row.key} row={row} />
            ))}
          </ul>
        )}
      </section>
      )}

      {scoped?.showGiftDaily && (
        <section className="mb-6 rounded-xl border border-gray-200 bg-white shadow-sm">
          <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold text-gray-900">回禮每日更新</h2>
            {filter === 'gift' && scoped && (
              <p className="mt-1 text-sm text-gray-600">
                {scoped.summaryParts.map((part, index) => (
                  <span key={part.label}>
                    {index > 0 ? ' · ' : ''}
                    {part.label} <strong>{part.value}</strong> {part.unit}
                  </span>
                ))}
              </p>
            )}
            <p className="mt-1 text-sm text-gray-500">
              紅色係改過（改數量、改地址）。新訂單不是修改。有記錄時間先顯示時間。
            </p>
          </div>
          {giftDays.length === 0 ? (
            <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">
              尚未有回禮更新。下次 ClickUp 同步若有新訂單、改數量或改地址，會按更新日期列在這裡。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[40rem] text-sm">
                <thead>
                  <tr className="border-b border-gray-200 text-left text-xs font-medium text-gray-400">
                    <th className="whitespace-nowrap px-4 py-2 sm:px-5">更新日期</th>
                    <th className="px-4 py-2">更新咗咩</th>
                    <th className="whitespace-nowrap px-4 py-2 sm:px-5">ClickUp</th>
                  </tr>
                </thead>
                {giftDays.map((day) => (
                  <tbody key={day.date}>
                    <tr className="bg-gray-50">
                      <td colSpan={3} className="px-4 py-2 text-sm font-semibold text-gray-900 sm:px-5">
                        {day.heading}
                      </td>
                    </tr>
                    {day.rows.map((row) => {
                      const changed = isGiftChangeTag(row.tag);
                      return (
                        <tr key={row.key} className="border-b border-gray-100 align-top">
                          <td className="whitespace-nowrap px-4 py-3 text-gray-700 sm:px-5">{row.eventTime || '—'}</td>
                          <td className="px-4 py-3" style={changed ? { color: '#c00', fontWeight: 700 } : undefined}>
                            {formatGiftUpdateDetail(row)}
                          </td>
                          <td className="whitespace-nowrap px-4 py-3 sm:px-5">
                            <SourceLink href={row.sourceUrl} label="ClickUp" />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                ))}
              </table>
            </div>
          )}
        </section>
      )}

      {scoped?.showWooSections && (
      <>
      <section className="mb-6 rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">網上訂單</h2>
          <p className="mt-1 text-sm text-gray-500">
            目標寄出日以收貨日前 {page?.shipOffsetDays ?? 1} 日計算。今日未寄出的訂單置頂。
            {page ? ` ${page.cutoffHour}:00 後仍未寄出會以紅色標示（截止時間尚未確認，只在此頁顯示）。` : ''}
          </p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[48rem] text-sm">
            <thead>
              <tr className="border-b border-gray-200 text-left text-xs font-medium text-gray-400">
                <th className="whitespace-nowrap px-4 py-2 sm:px-5">order number</th>
                <th className="whitespace-nowrap px-4 py-2">Name</th>
                <th className="whitespace-nowrap px-4 py-2">Delivery Date</th>
                <th className="whitespace-nowrap px-4 py-2 sm:px-5">Notes</th>
              </tr>
            </thead>
            <tbody>
              {(scoped?.wooOrders || []).length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-6 text-gray-500 sm:px-5">
                    這個狀態沒有網上訂單。
                  </td>
                </tr>
              ) : (
                scoped?.wooOrders.map((row) => (
                  <tr key={row.orderId} className="border-b border-gray-100 align-top">
                    <td className="px-4 py-3 sm:px-5">
                      <SourceLink href={row.sourceUrl || row.localUrl} label={`#${row.orderNumber}`} />
                      {row.pinned && (
                        <div className="mt-1 text-xs" style={toneStyle(row.tone)}>
                          置頂
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-4 py-3 text-gray-800">{row.name}</td>
                    <td className="whitespace-nowrap px-4 py-3">
                      <TargetShipEditor
                        row={row}
                        readOnly={readOnly}
                        saving={savingId === row.orderId}
                        onSave={reschedule}
                      />
                    </td>
                    <td className="px-4 py-3 text-gray-700 sm:px-5">{row.notes || '—'}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      <section className="mb-6 rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="flex items-center justify-between border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">出貨日曆</h2>
          <div className="flex items-center gap-2 text-sm">
            <button
              type="button"
              className="rounded border border-gray-200 px-2 py-1 hover:bg-gray-50"
              onClick={() => page && setMonth(shiftMonth(page.calendar.year, page.calendar.month, -1))}
            >
              上一月
            </button>
            <span className="min-w-[6rem] text-center font-medium text-gray-800">{monthLabel}</span>
            <button
              type="button"
              className="rounded border border-gray-200 px-2 py-1 hover:bg-gray-50"
              onClick={() => page && setMonth(shiftMonth(page.calendar.year, page.calendar.month, 1))}
            >
              下一月
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
        <div className="grid min-w-[42rem] grid-cols-7 gap-1 p-3 sm:p-4">
          {WEEKDAYS.map((day) => (
            <div key={day} className="pb-1 text-center text-xs font-medium text-gray-400">
              {day}
            </div>
          ))}
          {(page?.calendar.days || []).map((day, index) => (
            <div
              key={day.date || `pad-${index}`}
              className={`min-h-[4.5rem] rounded-md border px-1 py-1 text-center ${
                day.inMonth ? 'border-gray-100 bg-white' : 'border-transparent'
              }`}
            >
              {day.inMonth && (
                <>
                  <div
                    className="text-xs"
                    style={day.isToday || day.isTomorrow ? toneStyle(day.isToday ? 'today' : 'tomorrow') : undefined}
                  >
                    {day.day}
                  </div>
                  {day.count > 0 && (
                    <div
                      className="mt-1 whitespace-nowrap text-[11px] leading-tight"
                      style={day.isToday || day.isTomorrow ? toneStyle(day.isToday ? 'today' : 'tomorrow') : { fontWeight: 600 }}
                    >
                      {day.label}
                    </div>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
        </div>
      </section>

      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">改期紀錄</h2>
        </div>
        {log.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">尚未有改期紀錄。更改網上訂單的目標寄出日後會記在這裡。</p>
        ) : (
          <ul className="divide-y divide-gray-100">
            {log.map((entry) => (
              <li key={entry.id} className="px-4 py-3 text-sm sm:px-5">
                <span style={{ color: '#c00', fontWeight: 700 }}>{entry.line}</span>
                {entry.createdAt && <span className="ml-2 text-xs text-gray-400">{entry.createdAt}</span>}
              </li>
            ))}
          </ul>
        )}
      </section>
      </>
      )}
    </AppLayout>
  );
}

function TargetShipEditor({
  row,
  readOnly,
  saving,
  onSave,
}: {
  row: OpsWooRow;
  readOnly: boolean;
  saving: boolean;
  onSave: (row: OpsWooRow, targetShipDate: string) => void;
}) {
  const [value, setValue] = useState(row.targetShipDate);
  useEffect(() => {
    setValue(row.targetShipDate);
  }, [row.targetShipDate]);
  const style = toneStyle(row.tone);
  return (
    <div>
      <div className="text-gray-700">收貨 {row.deliveryDate || '—'}</div>
      <div className="mt-1 text-xs text-gray-500">目標寄出</div>
      <div className="text-sm" style={style}>
        {row.targetShipDate || '—'}
      </div>
      {!readOnly && (
        <div className="mt-1 flex items-center gap-2">
          <input
            type="date"
            aria-label={`目標寄出 ${row.orderNumber}`}
            className="rounded border border-gray-200 px-2 py-1 text-sm text-gray-900"
            value={value}
            disabled={saving}
            onChange={(event) => setValue(event.target.value)}
          />
          <button
            type="button"
            className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-800 hover:bg-gray-50 disabled:opacity-50"
            disabled={saving || !value || value === row.targetShipDate}
            onClick={() => onSave(row, value)}
          >
            {saving ? '儲存中…' : '改期'}
          </button>
        </div>
      )}
    </div>
  );
}

function BoardLine({ row }: { row: OpsBoardRow }) {
  const style = toneStyle(row.tone);
  return (
    <li className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[6.5rem_9rem_6.5rem_5.5rem_1fr_4.5rem] sm:items-center sm:gap-3 sm:px-5">
      <span className="font-mono text-gray-900">
        <SourceLink href={row.localUrl || row.sourceUrl} label={`#${row.orderNumber || '—'}`} />
      </span>
      <span className="text-gray-800">{row.name || '—'}</span>
      <span style={style}>{row.date || '—'}</span>
      <span>
        <span className="inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs" style={style}>
          {row.tag}
        </span>
      </span>
      <span style={style}>{row.headline}</span>
      <SourceLink href={row.sourceUrl} label={row.source === 'gift' ? 'ClickUp' : 'Woo'} />
    </li>
  );
}
