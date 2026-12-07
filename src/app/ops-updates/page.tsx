'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import AppLayout from '@/components/AppLayout';
import OpsTagFilter from '@/components/OpsTagFilter';
import OpsUpdateFeed from '@/components/OpsUpdateFeed';
import { useAuth } from '@/components/AuthProvider';
import {
  buildOpsFeed,
  filterOpsFeedByTags,
  formatOpsTagQuery,
  opsFeedTagChips,
  parseOpsTagFilter,
  toggleOpsTagFilter,
  type OpsFeedReschedule,
  type OpsPageModel,
} from '@/lib/ops-updates';

export default function OpsUpdatesPage() {
  const { isSectionReadOnly } = useAuth();
  const readOnly = isSectionReadOnly('orders');
  const [page, setPage] = useState<OpsPageModel | null>(null);
  const [reschedules, setReschedules] = useState<OpsFeedReschedule[]>([]);
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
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
    const query = new URLSearchParams(window.location.search).get('tags');
    setSelectedTags(parseOpsTagFilter(query));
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
  const days = useMemo(() => filterOpsFeedByTags(loadedDays, selectedTags), [loadedDays, selectedTags]);

  function toggleTag(tag: string) {
    const next = toggleOpsTagFilter(selectedTags, tag);
    setSelectedTags(next);
    const url = new URL(window.location.href);
    const query = formatOpsTagQuery(next);
    if (query) url.searchParams.set('tags', query);
    else url.searchParams.delete('tags');
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    window.history.replaceState(null, '', nextUrl);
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
          <OpsUpdateFeed days={days} />
        )}
      </section>

      {page && anomalies.length === 0 && (
        <p className="mt-4 text-sm font-medium text-green-700">目前沒有異常。</p>
      )}
    </AppLayout>
  );
}
