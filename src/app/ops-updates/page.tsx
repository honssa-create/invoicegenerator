'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import AppLayout from '@/components/AppLayout';
import { useAuth } from '@/components/AuthProvider';
import {
  buildOpsFeed,
  opsFeedTypeChips,
  type OpsFeedReschedule,
  type OpsPageModel,
} from '@/lib/ops-updates';

function SourceLink({ href, label }: { href: string; label: string }) {
  if (!href) return <span className="text-gray-400">—</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
      {label}
    </a>
  );
}

export default function OpsUpdatesPage() {
  const { isSectionReadOnly } = useAuth();
  const readOnly = isSectionReadOnly('orders');
  const [page, setPage] = useState<OpsPageModel | null>(null);
  const [reschedules, setReschedules] = useState<OpsFeedReschedule[]>([]);
  const [chip, setChip] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');

  const load = useCallback(async () => {
    setError('');
    const res = await fetch('/api/orders/ops-updates');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '無法載入');
    setPage(data.page);
    setReschedules(data.rescheduleLog || []);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    load()
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '無法載入');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [load]);

  const giftRows = useMemo(() => page?.board.filter((row) => row.source === 'gift') || [], [page]);
  const allDays = useMemo(() => {
    if (!page) return [];
    return buildOpsFeed({ giftRows, reschedules, today: page.today, chip: 'all' });
  }, [page, giftRows, reschedules]);
  const chips = useMemo(() => opsFeedTypeChips(allDays.flatMap((day) => day.rows)), [allDays]);
  const days = useMemo(() => {
    if (!page) return [];
    return buildOpsFeed({ giftRows, reschedules, today: page.today, chip });
  }, [page, giftRows, reschedules, chip]);

  const anomalies = page?.anomalies || [];
  const configured = Boolean(page?.nestieeConfigured || page?.clickupConfigured);

  async function syncNow() {
    setSyncing(true);
    setSyncNote('');
    setError('');
    try {
      const res = await fetch('/api/orders/ops-updates/sync', { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || '同步失敗');
      if (data.ok === false) setSyncNote('');
      else {
        const errors = (data.results || []).flatMap((row: { errors?: string[] }) => row.errors || []);
        setSyncNote(errors.length ? errors.slice(0, 3).join(' ') : '已從 nestiee / ClickUp 更新訂單。');
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : '同步失敗');
    } finally {
      setSyncing(false);
    }
  }

  return (
    <AppLayout>
      <div className="page-header">
        <div>
          <h1 className="page-title">營運更新及異常</h1>
          <p className="mt-1 text-sm text-gray-500">內部更新。看有冇改過、改咗咩、幾時改。</p>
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

      <div className="mb-4 flex flex-wrap gap-2" role="tablist" aria-label="更新類型">
        {chips.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={chip === item.id}
            onClick={() => setChip(item.id)}
            className={`rounded-full border px-3 py-1 text-sm ${
              chip === item.id ? 'border-gray-900 bg-gray-900 text-white' : 'border-gray-300 bg-white text-gray-700'
            }`}
          >
            {item.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {syncNote && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{syncNote}</div>
      )}
      {page && !configured && (
        <p className="mb-4 text-sm text-amber-900">
          尚未設定即時同步。已儲存的更新仍會顯示。到{' '}
          <Link href="/settings" className="underline">
            設定 → 整合
          </Link>
          。
        </p>
      )}

      {anomalies.length > 0 && (
        <div className="mb-4 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm" style={{ color: '#c00' }}>
          {anomalies.map((row) => (
            <p key={row.orderId}>
              <span className="font-bold">#{row.orderNumber} {row.name}</span>
              {' '}
              {row.reason}
            </p>
          ))}
        </div>
      )}

      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">最新更新動態</h2>
          {chip === 'rule' && (
            <p className="mt-1 text-sm text-gray-500">尚未有已儲存的規則公告。下面這行是示例，不是真實公告。</p>
          )}
        </div>
        {loading && !page ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">載入中…</p>
        ) : days.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">這個範圍暫無更新。</p>
        ) : (
          <div>
            <div className="hidden grid-cols-[4.5rem_9.5rem_10.5rem_1fr_4.5rem] gap-3 border-b border-gray-100 px-5 py-2 text-xs font-medium text-gray-400 sm:grid">
              <span>時間</span>
              <span>類型</span>
              <span>單號／客人</span>
              <span>更新咗咩（前 → 後）</span>
              <span>ClickUp</span>
            </div>
            {days.map((day) => (
              <div key={day.date}>
                <div className="bg-gray-50 px-4 py-2 text-sm font-semibold text-gray-900 sm:px-5">{day.heading}</div>
                {day.rows.map((row) => (
                  <article key={row.key} className="border-b border-gray-100 px-4 py-3 sm:px-5">
                    <div className="text-sm sm:grid sm:grid-cols-[4.5rem_9.5rem_10.5rem_1fr_4.5rem] sm:items-start sm:gap-3">
                      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 sm:contents">
                        <span className="text-gray-700">{row.time || '—'}</span>
                        <span className="flex flex-wrap gap-1">
                          {row.tags.map((label) => {
                            const quiet = label === '新訂單' || label === '規則';
                            return (
                              <span
                                key={label}
                                className="inline-block rounded px-1.5 py-0.5 text-xs font-bold"
                                style={quiet ? { background: '#f3f4f6', color: '#374151' } : { background: '#fff1f0', color: '#c00' }}
                              >
                                {label}
                              </span>
                            );
                          })}
                        </span>
                        <span className="font-medium text-gray-900">{row.orderLabel}</span>
                      </div>
                      <div className="mt-1 flex items-start justify-between gap-3 sm:contents">
                        <span>
                          {row.sample && <span className="mr-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">示例</span>}
                          {row.plain ? (
                            <span className="text-gray-800">{row.plain}</span>
                          ) : (
                            <>
                              <span className="text-gray-400">{row.before || '—'}</span>
                              <span className="mx-1 text-gray-400">→</span>
                              <span className="font-bold" style={{ color: '#c00' }}>{row.after || '—'}</span>
                            </>
                          )}
                        </span>
                        <span className="shrink-0">
                          {row.category === 'WEDDING' ? <SourceLink href={row.sourceUrl} label="ClickUp" /> : <span className="text-gray-400">—</span>}
                        </span>
                      </div>
                    </div>
                  </article>
                ))}
              </div>
            ))}
          </div>
        )}
      </section>

      {page && anomalies.length === 0 && (
        <p className="mt-4 text-sm font-medium text-green-700">目前沒有異常。</p>
      )}
    </AppLayout>
  );
}
