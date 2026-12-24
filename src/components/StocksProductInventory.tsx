'use client';

import { useCallback, useEffect, useState } from 'react';
import KitchenShippingBoxInventory, {
  type ProductInventoryUpdate,
} from '@/components/KitchenShippingBoxInventory';
import { BTN, bi } from '@/lib/ui-labels';
import type { InventoryProductRow, ShippingBoxRow } from '@/lib/kitchen';

type AdjustMode = 'set' | 'add';

type AdjustTarget =
  | { kind: 'shipping_box'; box: ShippingBoxRow }
  | { kind: 'custom'; product: InventoryProductRow };

export default function StocksProductInventory() {
  const [boxes, setBoxes] = useState<ShippingBoxRow[]>([]);
  const [products, setProducts] = useState<InventoryProductRow[]>([]);
  const [isAdmin, setIsAdmin] = useState(false);
  const [canWrite, setCanWrite] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [adjustTarget, setAdjustTarget] = useState<AdjustTarget | null>(null);
  const [adjustMode, setAdjustMode] = useState<AdjustMode>('set');
  const [adjustInput, setAdjustInput] = useState('');

  const applyInventory = useCallback((next: ProductInventoryUpdate | undefined) => {
    if (!next) return;
    setBoxes(next.shippingBoxes ?? []);
    setProducts(next.inventoryProducts ?? []);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/stocks/product-inventory');
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || bi('Failed to load product inventory', '無法載入產品庫存'));
        return;
      }
      applyInventory(data);
      setIsAdmin(Boolean(data.isAdmin));
      setCanWrite(Boolean(data.canWrite));
    } catch {
      setError(bi('Failed to load product inventory', '無法載入產品庫存'));
    } finally {
      setLoading(false);
    }
  }, [applyInventory]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!success) return;
    const timer = setTimeout(() => setSuccess(''), 4500);
    return () => clearTimeout(timer);
  }, [success]);

  const currentQty =
    adjustTarget?.kind === 'shipping_box'
      ? adjustTarget.box.quantity
      : adjustTarget?.kind === 'custom'
        ? adjustTarget.product.quantity
        : 0;
  const adjustLabel =
    adjustTarget?.kind === 'shipping_box'
      ? adjustTarget.box.label
      : adjustTarget?.kind === 'custom'
        ? adjustTarget.product.name
        : '';

  const openAdjustBox = (box: ShippingBoxRow) => {
    if (!canWrite || busy) return;
    setError('');
    setAdjustTarget({ kind: 'shipping_box', box });
    setAdjustMode('set');
    setAdjustInput(String(box.quantity));
  };

  const openAdjustProduct = (product: InventoryProductRow) => {
    if (!canWrite || busy) return;
    setError('');
    setAdjustTarget({ kind: 'custom', product });
    setAdjustMode('set');
    setAdjustInput(String(product.quantity));
  };

  const submitAdjust = async () => {
    if (!adjustTarget || !canWrite || busy) return;
    const parsed = Number(adjustInput);
    if (adjustInput.trim() === '' || !Number.isFinite(parsed)) {
      setError(bi('Invalid quantity', '數量無效'));
      return;
    }
    const quantity = adjustMode === 'set' ? parsed : currentQty + parsed;
    if (quantity < 0) {
      setError(bi('Quantity cannot be negative', '數量不可為負'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/stocks/product-inventory/adjust', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          adjustTarget.kind === 'custom'
            ? { productId: adjustTarget.product.id, quantity }
            : { boxId: adjustTarget.box.boxId, quantity },
        ),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error || bi('Failed to adjust stock', '調整庫存失敗'));
        return;
      }
      applyInventory(data.state);
      setAdjustTarget(null);
      setAdjustInput('');
      setSuccess(bi('Stock adjusted', '庫存已調整'));
    } catch {
      setError(bi('Failed to adjust stock', '調整庫存失敗'));
    } finally {
      setBusy(false);
    }
  };

  const preview =
    adjustTarget && adjustInput.trim() !== '' && Number.isFinite(Number(adjustInput))
      ? adjustMode === 'set'
        ? Number(adjustInput)
        : currentQty + Number(adjustInput)
      : null;

  return (
    <div className="mb-6">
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
        <div className="rounded-xl border border-gray-200 bg-white p-12 text-center">
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-brand-600 mx-auto" />
        </div>
      ) : (
        <KitchenShippingBoxInventory
          boxes={boxes}
          products={products}
          isAdmin={isAdmin}
          canSetQuantity={canWrite}
          busy={busy}
          onAdjust={openAdjustBox}
          onAdjustProduct={openAdjustProduct}
          onImported={applyInventory}
          onError={(message) => {
            setSuccess('');
            setError(message);
          }}
          onSuccess={(message) => {
            setError('');
            setSuccess(message);
          }}
          onBusy={setBusy}
          importUrl="/api/stocks/product-inventory/import"
          createProductUrl="/api/stocks/product-inventory/products"
          className="rounded-xl border border-gray-200 bg-white p-5"
        />
      )}

      {adjustTarget && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md p-6">
            <h3 className="text-lg font-semibold mb-1">{bi('Set quantity', '設定')}</h3>
            <p className="text-sm text-gray-600 mb-4">{adjustLabel}</p>
            <p className="text-sm text-gray-500 mb-3">
              {bi('Current stock', '目前庫存')}:{' '}
              <span className="font-medium text-gray-800 tabular-nums">{currentQty}</span>
            </p>
            <div className="flex rounded-lg border border-gray-200 p-0.5 mb-4">
              <button
                type="button"
                onClick={() => {
                  setAdjustMode('set');
                  setAdjustInput(String(currentQty));
                }}
                className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                  adjustMode === 'set' ? 'bg-brand-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                }`}
              >
                {bi('Set absolute', '設定絕對數量')}
              </button>
              <button
                type="button"
                onClick={() => {
                  setAdjustMode('add');
                  setAdjustInput('');
                }}
                className={`flex-1 px-3 py-2 rounded-md text-sm font-medium transition-colors ${
                  adjustMode === 'add' ? 'bg-brand-600 text-white' : 'text-gray-600 hover:bg-gray-50'
                }`}
              >
                {bi('Add amount', '加減數量')}
              </button>
            </div>
            <label className="block text-sm text-gray-600 mb-1">
              {adjustMode === 'set'
                ? bi('New stock level', '新庫存量')
                : bi('Amount to add (use − to subtract)', '加減數量（減少請用 −）')}
            </label>
            <input
              type="number"
              step="1"
              className="w-full border border-gray-300 rounded-lg px-3 py-2 mb-2 tabular-nums"
              value={adjustInput}
              onChange={(e) => setAdjustInput(e.target.value)}
              autoFocus
            />
            {preview != null && (
              <p className={`text-sm mb-4 tabular-nums ${preview < 0 ? 'text-red-600' : 'text-gray-500'}`}>
                {bi('Result', '結果')}:{' '}
                <span className="font-medium text-gray-800">{Math.max(0, Math.floor(preview))}</span>
                {preview < 0 && <span className="ml-2">{bi('(invalid)', '（無效）')}</span>}
              </p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="btn border border-gray-300 text-gray-700"
                onClick={() => setAdjustTarget(null)}
                disabled={busy}
              >
                {BTN.cancel}
              </button>
              <button
                type="button"
                className="btn bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                onClick={() => void submitAdjust()}
                disabled={busy || preview == null || preview < 0}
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
