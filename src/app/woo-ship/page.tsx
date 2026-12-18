'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import AppLayout from '@/components/AppLayout';
import { ShipDashboardLinks, WooChangePanel, WooShipDateFilterBar, WooShipTable } from '@/components/ShipDashboard';
import { useAuth } from '@/components/AuthProvider';
import {
  filterWooShipBoard,
  wooShipDateFilterActive,
  type ShipChange,
  type WooShipDateField,
  type WooShipDay,
  type WooShipRow,
} from '@/lib/ship-dashboards';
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
  const [dateField, setDateField] = useState<WooShipDateField>('ship');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const load = useCallback(async () => {
    setError('');
    const res = await fetch('/api/orders/woo-ship', { cache: 'no-store' });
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

  const dateFilter = useMemo(
    () => (dateFrom || dateTo ? { field: dateField, from: dateFrom, to: dateTo || dateFrom } : null),
    [dateField, dateFrom, dateTo],
  );
  const visible = useMemo(
    () => filterWooShipBoard(page?.days || [], page?.undated || [], dateFilter),
    [page, dateFilter],
  );
  const visibleCount =
    visible.days.reduce((sum, day) => sum + day.rows.length, 0) + visible.undated.length;
  const filtering = wooShipDateFilterActive(dateFilter);

  async function syncNow() {
    setSyncing(true);
    setSyncNote('');
    setError('');
    try {
      const res = await fetch(WOO_SHIP_SYNC_API, { method: 'POST', credentials: 'same-origin' });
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
      <div className="woo-ship-page">
        <div className="page-header">
          <div>
            <h1 className="page-title">網上訂單出貨</h1>
            <p className="mt-1 text-sm text-gray-500">
              只列出狀態是處理中的訂單。星期六、日、一收貨，寄出日期是前一個星期五；星期二至五收貨，寄出日期是收貨日期減 1 日。每日 09:30、15:00、17:15（香港時間）自動從 WooCommerce 更新。
              {page ? ` 共 ${page.orderCount} 單。` : ''}
              {filtering ? ` 顯示 ${visibleCount} 單。` : ''}
            </p>
          </div>
          <div className="page-actions woo-ship-no-print">
            <button
              type="button"
              onClick={() => window.print()}
              className="btn border border-gray-300 bg-white text-gray-800 hover:border-gray-900"
            >
              列印
            </button>
            {!readOnly && (
              <button
                type="button"
                onClick={syncNow}
                disabled={syncing}
                className="btn bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {syncing ? '更新中…' : '更新訂單狀態'}
              </button>
            )}
          </div>
        </div>

        <div className="woo-ship-no-print">
          <ShipDashboardLinks current="/woo-ship" />
        </div>

        {error && (
          <div className="woo-ship-no-print mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error}
          </div>
        )}
        {syncNote && (
          <div className="woo-ship-no-print mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
            {syncNote}
          </div>
        )}

        <div className="woo-ship-no-print">
          <WooChangePanel changes={page?.changes || []} today={page?.today || ''} />
        </div>

        <section className="rounded-xl border border-gray-200 bg-white shadow-sm print:border-0 print:shadow-none">
          <div className="flex flex-col gap-3 border-b border-gray-100 px-4 py-3 sm:px-5">
            <h2 className="text-base font-semibold text-gray-900">待寄出</h2>
            <WooShipDateFilterBar
              field={dateField}
              from={dateFrom}
              to={dateTo}
              today={page?.today || ''}
              onField={setDateField}
              onFrom={(value) => {
                setDateFrom(value);
                if (!value) {
                  setDateTo('');
                  return;
                }
                if (!dateTo || dateTo < value) setDateTo(value);
              }}
              onTo={(value) => {
                if (!value && dateFrom) {
                  setDateTo(dateFrom);
                  return;
                }
                setDateTo(value);
                if (value && dateFrom && dateFrom > value) setDateFrom(value);
              }}
              onClear={() => {
                setDateFrom('');
                setDateTo('');
              }}
            />
          </div>
          {loading && !page ? (
            <p className="px-4 py-6 text-sm text-gray-500 sm:px-5">載入中…</p>
          ) : (
            <WooShipTable
              days={visible.days}
              undated={visible.undated}
              changes={page?.changes || []}
              emptyLabel={filtering ? '這個日期範圍沒有訂單。' : '沒有處理中的網上訂單。'}
            />
          )}
        </section>
      </div>
    </AppLayout>
  );
}
