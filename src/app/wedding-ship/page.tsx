'use client';

import { useCallback, useEffect, useState } from 'react';
import AppLayout from '@/components/AppLayout';
import { ShipDashboardLinks, WeddingShipTable } from '@/components/ShipDashboard';
import { useAuth } from '@/components/AuthProvider';
import type { WeddingShipDay, WeddingShipRow } from '@/lib/ship-dashboards';

interface WeddingShipPageData {
  today: string;
  days: WeddingShipDay[];
  undated: WeddingShipRow[];
  orderCount: number;
  mismatchCount: number;
}

export default function WeddingShipPage() {
  const { isSectionReadOnly } = useAuth();
  const readOnly = isSectionReadOnly('orders');
  const [page, setPage] = useState<WeddingShipPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');

  const load = useCallback(async () => {
    setError('');
    const res = await fetch('/api/orders/wedding-ship');
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || '無法載入');
    setPage(data.page);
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
          <h1 className="page-title">回禮訂單出貨</h1>
          <p className="mt-1 text-sm text-gray-500">
            只列未寄出的回禮訂單，按收貨日期排列。ClickUp 同 WooCommerce 唔同會標資料不符。
            {page ? ` 共 ${page.orderCount} 單，${page.mismatchCount} 單資料不符。` : ''}
          </p>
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

      <ShipDashboardLinks current="/wedding-ship" />

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {syncNote && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{syncNote}</div>
      )}

      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">待寄出</h2>
        </div>
        {loading && !page ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">載入中…</p>
        ) : (
          <WeddingShipTable days={page?.days || []} undated={page?.undated || []} />
        )}
      </section>
    </AppLayout>
  );
}
