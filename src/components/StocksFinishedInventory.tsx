'use client';

import { useCallback, useEffect, useState } from 'react';
import { BTN, bi } from '@/lib/ui-labels';
import type { FinishedRow } from '@/lib/kitchen';

type Bucket = 'daily' | 'wedding';

type AdjustTarget = {
  sku: string;
  label: string;
  bucket: Bucket;
  current: number;
};

export default function StocksFinishedInventory() {
  const [rows, setRows] = useState<FinishedRow[]>([]);
  const [canWrite, setCanWrite] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [adjust, setAdjust] = useState<AdjustTarget | null>(null);
  const [adjustInput, setAdjustInput] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/stocks/finished-inventory');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || bi('Failed to load bottle inventory', '無法載入樽裝庫存'));
        return;
      }
      setRows(Array.isArray(data.finished) ? data.finished : []);
      setCanWrite(Boolean(data.canWrite));
    } catch {
      setError(bi('Failed to load bottle inventory', '無法載入樽裝庫存'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!success) return;
    const timer = setTimeout(() => setSuccess(''), 4500);
    return () => clearTimeout(timer);
  }, [success]);

  const openAdjust = (row: FinishedRow, bucket: Bucket) => {
    if (!canWrite || busy) return;
    setError('');
    const current = bucket === 'wedding' ? Number(row.weddingQuantity) || 0 : Number(row.quantity) || 0;
    setAdjust({ sku: row.sku, label: row.label, bucket, current });
    setAdjustInput(String(current));
  };

  const submitAdjust = async () => {
    if (!adjust || !canWrite || busy) return;
    const parsed = Number(adjustInput);
    if (adjustInput.trim() === '' || !Number.isFinite(parsed) || parsed < 0) {
      setError(bi('Quantity must be 0 or more', '數量須為 0 或以上'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/stocks/finished-inventory/adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sku: adjust.sku,
          bucket: adjust.bucket,
          quantity: Math.floor(parsed),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || bi('Failed to set quantity', '設定數量失敗'));
        return;
      }
      if (Array.isArray(data.finished)) setRows(data.finished);
      setAdjust(null);
      setAdjustInput('');
      setSuccess(bi('Quantity saved', '數量已儲存'));
    } catch {
      setError(bi('Failed to set quantity', '設定數量失敗'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mb-6 rounded-xl border border-gray-200 bg-white p-5">
      <div className="mb-3">
        <h2 className="font-semibold text-gray-900">{bi('Bird nest bottle stock', '燕窩樽裝庫存')}</h2>
        <p className="text-xs text-gray-500 mt-1 max-w-3xl">
          {bi(
            'Daily stock is the loose-bottle quantity shown on 燕窩生產排程. Wedding stock is 回禮庫存. Set writes the number you enter.',
            '日常庫存即燕窩生產排程顯示的單樽數量。回禮庫存是婚禮回禮樽數。設定會寫入你輸入的數量。',
          )}
        </p>
      </div>

      {error && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}
        </div>
      )}
      {success && (
        <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          {success}
        </div>
      )}

      {loading ? (
        <div className="p-8 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600 mx-auto" />
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-500 border-b">
                <th className="py-2 pr-3">{bi('Size / flavor', '容量/口味')}</th>
                <th className="py-2 pr-3 text-right">{bi('Daily stock', '日常庫存')}</th>
                {canWrite && <th className="py-2 pr-3 text-right">{bi('Action', '操作')}</th>}
                <th className="py-2 pr-3 text-right">{bi('Wedding stock', '回禮庫存')}</th>
                {canWrite && <th className="py-2 text-right">{bi('Action', '操作')}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.sku} className="border-b border-gray-50">
                  <td className="py-2 pr-3 text-gray-900">{row.label}</td>
                  <td className="py-2 pr-3 text-right font-medium tabular-nums">{row.quantity}</td>
                  {canWrite && (
                    <td className="py-2 pr-3 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openAdjust(row, 'daily')}
                        className="text-xs text-brand-600 hover:underline disabled:opacity-40"
                      >
                        設定
                      </button>
                    </td>
                  )}
                  <td className="py-2 pr-3 text-right font-medium tabular-nums">
                    {row.weddingQuantity ?? 0}
                  </td>
                  {canWrite && (
                    <td className="py-2 text-right">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => openAdjust(row, 'wedding')}
                        className="text-xs text-brand-600 hover:underline disabled:opacity-40"
                      >
                        設定
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {adjust && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h3 className="text-lg font-semibold mb-1">{bi('Set quantity', '設定')}</h3>
            <p className="text-sm text-gray-600 mb-1">{adjust.label}</p>
            <p className="text-sm text-gray-500 mb-4">
              {adjust.bucket === 'wedding'
                ? bi('Wedding stock', '回禮庫存')
                : bi('Daily stock', '日常庫存')}
              {': '}
              <span className="font-medium text-gray-800 tabular-nums">{adjust.current}</span>
            </p>
            <label className="block text-sm text-gray-600 mb-1">
              {bi('New stock level', '新庫存量')}
            </label>
            <input
              type="number"
              min={0}
              step="1"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 mb-4 tabular-nums"
              value={adjustInput}
              onChange={(e) => setAdjustInput(e.target.value)}
              autoFocus
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="btn border border-gray-300 text-gray-700"
                onClick={() => setAdjust(null)}
                disabled={busy}
              >
                {BTN.cancel}
              </button>
              <button
                type="button"
                className="btn bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                onClick={() => void submitAdjust()}
                disabled={busy || adjustInput.trim() === '' || Number(adjustInput) < 0}
              >
                {busy ? BTN.saving : BTN.save}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
