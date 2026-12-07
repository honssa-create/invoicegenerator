'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import AppLayout from '@/components/AppLayout';
import OpsDateFilterBar from '@/components/OpsDateFilter';
import OpsTagFilter from '@/components/OpsTagFilter';
import OpsUpdateFeed from '@/components/OpsUpdateFeed';
import { useAuth } from '@/components/AuthProvider';
import { addCalendarDays } from '@/lib/wedding-gift-confirmation';
import {
  OPS_SHIP_FOCUS_LABEL,
  buildOpsFeed,
  filterOpsFeed,
  formatOpsDateFromQuery,
  formatOpsDateToQuery,
  formatOpsTagQuery,
  opsFeedTagChips,
  opsShipFocusCounts,
  parseOpsDateFilter,
  parseOpsShipFocus,
  parseOpsTagFilter,
  toggleOpsShipFocus,
  toggleOpsTagFilter,
  type OpsDateFilter,
  type OpsFeedReschedule,
  type OpsPageModel,
  type OpsShipFocus,
} from '@/lib/ops-updates';

export default function OpsUpdatesPage() {
  const { isSectionReadOnly } = useAuth();
  const readOnly = isSectionReadOnly('orders');
  const [page, setPage] = useState<OpsPageModel | null>(null);
  const [reschedules, setReschedules] = useState<OpsFeedReschedule[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [shipFocus, setShipFocus] = useState<OpsShipFocus[]>([]);
  const [dateFilter, setDateFilter] = useState<OpsDateFilter | null>(null);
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

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setSelectedTags(parseOpsTagFilter(params.get('tags')));
    setQuery(params.get('q') || '');
    setShipFocus(parseOpsShipFocus(params.get('ship')));
    setDateFilter(parseOpsDateFilter(params.get('from'), params.get('to')));
  }, []);

  const loadedDays = useMemo(() => {
    if (!page) return [];
    return buildOpsFeed({
      giftRows: page.board.filter((row) => row.source === 'gift'),
      reschedules,
      today: page.today,
      chip: 'all',
    });
  }, [page, reschedules]);

  const tagChips = useMemo(() => opsFeedTagChips(loadedDays), [loadedDays]);
  const shipCounts = useMemo(
    () => opsShipFocusCounts(loadedDays, page?.today || ''),
    [loadedDays, page?.today],
  );
  const hkToday = page?.today || '';
  const hkYesterday = hkToday ? addCalendarDays(hkToday, -1) : '';

  const days = useMemo(
    () =>
      filterOpsFeed(loadedDays, {
        tags: selectedTags,
        query,
        ship: shipFocus,
        date: dateFilter,
        today: hkToday,
      }),
    [loadedDays, selectedTags, query, shipFocus, dateFilter, hkToday],
  );

  function writeView(next: {
    tags: string[];
    query: string;
    ship: OpsShipFocus[];
    date: OpsDateFilter | null;
  }) {
    setSelectedTags(next.tags);
    setQuery(next.query);
    setShipFocus(next.ship);
    setDateFilter(next.date);
    const url = new URL(window.location.href);
    const tags = formatOpsTagQuery(next.tags);
    if (tags) url.searchParams.set('tags', tags);
    else url.searchParams.delete('tags');
    const q = next.query.trim();
    if (q) url.searchParams.set('q', q);
    else url.searchParams.delete('q');
    if (next.ship.length) url.searchParams.set('ship', next.ship.join(','));
    else url.searchParams.delete('ship');
    const from = formatOpsDateFromQuery(next.date);
    const to = formatOpsDateToQuery(next.date);
    if (from) url.searchParams.set('from', from);
    else url.searchParams.delete('from');
    if (to) url.searchParams.set('to', to);
    else url.searchParams.delete('to');
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`);
  }

  function toggleTag(tag: string) {
    writeView({ tags: toggleOpsTagFilter(selectedTags, tag), query, ship: shipFocus, date: dateFilter });
  }

  function toggleShip(focus: OpsShipFocus) {
    writeView({ tags: selectedTags, query, ship: toggleOpsShipFocus(shipFocus, focus), date: dateFilter });
  }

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

      <div className="mb-3 flex flex-col gap-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <input
            type="search"
            value={query}
            onChange={(event) =>
              writeView({ tags: selectedTags, query: event.target.value, ship: shipFocus, date: dateFilter })
            }
            placeholder="單號或客人姓名"
            aria-label="搜尋單號或客人姓名"
            className="w-full rounded-lg border border-gray-300 px-3 py-1.5 text-sm outline-none focus:border-gray-900 sm:w-64"
          />
          {(['today', 'tomorrow'] as OpsShipFocus[]).map((focus) => {
          const active = shipFocus.includes(focus);
          return (
            <button
              key={focus}
              type="button"
              aria-pressed={active}
              onClick={() => toggleShip(focus)}
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-bold ${
                active ? 'ring-2 ring-gray-900 ring-offset-1' : ''
              }`}
              style={
                focus === 'today'
                  ? {
                      color: active ? '#ffffff' : '#111827',
                      backgroundColor: active ? '#111827' : '#ffffff',
                      borderColor: '#111827',
                    }
                  : {
                      color: '#1E3A8A',
                      backgroundColor: active ? '#DBEAFE' : '#ffffff',
                      borderColor: '#93C5FD',
                    }
              }
            >
              <span>{OPS_SHIP_FOCUS_LABEL[focus]}</span>
              <span className="tabular-nums text-xs font-semibold opacity-80">{shipCounts[focus]}</span>
            </button>
          );
        })}
        </div>
        {hkToday && (
          <OpsDateFilterBar
            filter={dateFilter}
            today={hkToday}
            yesterday={hkYesterday}
            onChange={(date) => writeView({ tags: selectedTags, query, ship: shipFocus, date })}
          />
        )}
      </div>
      <OpsTagFilter chips={tagChips} selected={selectedTags} onToggle={toggleTag} />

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
        </div>
        {loading && !page ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">載入中…</p>
        ) : days.length === 0 ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">這個範圍暫無更新。</p>
        ) : (
          <OpsUpdateFeed days={days} today={page?.today || ''} />
        )}
      </section>

      {page && anomalies.length === 0 && (
        <p className="mt-4 text-sm font-medium text-green-700">目前沒有異常。</p>
      )}
    </AppLayout>
  );
}
