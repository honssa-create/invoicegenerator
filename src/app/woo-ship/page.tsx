'use client';

import { useCallback, useEffect, useState } from 'react';
import AppLayout from '@/components/AppLayout';
import { ShipDashboardLinks, WooChangePanel, WooShipTable } from '@/components/ShipDashboard';
import { useAuth } from '@/components/AuthProvider';
import type { ShipChange, WooShipDay, WooShipRow } from '@/lib/ship-dashboards';
import { WOO_SHIP_SYNC_API } from '@/lib/woo-ship-schedule';

interface WooShipPageData {
  today: string;
  days: WooShipDay[];
  undated: WooShipRow[];
  changes: ShipChange[];
  orderCount: number;
}

export default function WooShipPage() {
  const { isSectionReadOnly } = useAuth();
  const readOnly = isSectionReadOnly('orders');
  const [page, setPage] = useState<WooShipPageData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [syncNote, setSyncNote] = useState('');

  const load = useCallback(async () => {
    setError('');
    const res = await fetch('/api/orders/woo-ship');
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
      const res = await fetch(WOO_SHIP_SYNC_API, { method: 'POST' });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || data.ok === false) throw new Error(data.error || '同步失敗');
      const result = data.result as { fetched?: number; inserted?: number; updated?: number; errors?: string[] } | null;
      const errors = result?.errors || [];
      const summary = `已從 WooCommerce（nestiee）更新。讀取 ${result?.fetched ?? 0}，新增 ${result?.inserted ?? 0}，更新 ${result?.updated ?? 0}。`;
      setSyncNote(errors.length ? `${summary} ${errors.slice(0, 3).join(' ')}` : summary);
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
          <h1 className="page-title">網上訂單出貨</h1>
          <p className="mt-1 text-sm text-gray-500">
            只列出狀態是處理中的訂單。寄出日期是收貨日期減 1 日。每日 09:30、15:00、17:15（香港時間）自動從 WooCommerce 更新。
            {page ? ` 共 ${page.orderCount} 單。` : ''}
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

      <ShipDashboardLinks current="/woo-ship" />

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      )}
      {syncNote && (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">{syncNote}</div>
      )}

      <WooChangePanel changes={page?.changes || []} today={page?.today || ''} />

      <section className="rounded-xl border border-gray-200 bg-white shadow-sm">
        <div className="border-b border-gray-100 px-4 py-3 sm:px-5">
          <h2 className="text-base font-semibold text-gray-900">待寄出</h2>
        </div>
        {loading && !page ? (
          <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">載入中…</p>
        ) : (
          <WooShipTable
            days={page?.days || []}
            undated={page?.undated || []}
            changes={page?.changes || []}
          />
        )}
      </section>
    </AppLayout>
  );
}
