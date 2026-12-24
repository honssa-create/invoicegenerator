'use client';

import { Fragment, useMemo, useRef, useState } from 'react';
import { BTN, bi } from '@/lib/ui-labels';
import type { InventoryProductRow, KitchenState, ShippingBoxRow } from '@/lib/kitchen';
import { groupInventoryRowsByCategory } from '@/lib/inventory-product-category';
import {
  inventorySheetAoA,
  inventoryTableRows,
  previewShippingBoxStockImport,
  type InventoryImportSkipReason,
  type ShippingBoxImportPreview,
} from '@/lib/shipping-box-inventory';

export type ProductInventoryUpdate = Pick<KitchenState, 'shippingBoxes'> & {
  inventoryProducts?: InventoryProductRow[];
};

type KitchenShippingBoxInventoryProps = {
  boxes: ShippingBoxRow[];
  products: InventoryProductRow[];
  isAdmin: boolean;
  canSetQuantity?: boolean;
  busy: boolean;
  onAdjust: (box: ShippingBoxRow) => void;
  onAdjustProduct?: (product: InventoryProductRow) => void;
  onImported: (state: ProductInventoryUpdate) => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
  onBusy: (busy: boolean) => void;
  importUrl?: string;
  createProductUrl?: string;
  className?: string;
};

function shortfallClass(shortfall: number): string {
  return shortfall > 0 ? 'text-red-600 font-semibold' : 'text-green-700';
}

const SKIP_REASON: Record<InventoryImportSkipReason, string> = {
  blank_stock: bi('Blank stock — left unchanged', '庫存空白 — 不改'),
  invalid_stock: bi('Stock must be a whole number ≥ 0 — skipped', '庫存須為 0 或正整數 — 略過'),
  invalid_need: bi('Need must be a whole number ≥ 0 — skipped', '需要須為 0 或正整數 — 略過'),
  invalid_name: bi('Missing product name — skipped', '沒有產品名稱 — 略過'),
};

async function matrixFromSpreadsheet(file: File): Promise<unknown[][]> {
  const name = file.name.toLowerCase();
  const isCsv = name.endsWith('.csv') || file.type.includes('csv');
  if (!isCsv && !name.endsWith('.xlsx')) {
    throw new Error(bi('Use an .xlsx or .csv file', '請使用 .xlsx 或 .csv 檔'));
  }
  const XLSX = await import('xlsx');
  if (isCsv) {
    const text = (await file.text()).replace(/^\uFEFF/, '');
    const workbook = XLSX.read(text, { type: 'string' });
    const sheet = workbook.Sheets[workbook.SheetNames[0]];
    return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' }) as unknown[][];
  }
  const data = new Uint8Array(await file.arrayBuffer());
  const workbook = XLSX.read(data, { type: 'array' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  return XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' }) as unknown[][];
}

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export default function KitchenShippingBoxInventory({
  boxes,
  products,
  isAdmin,
  canSetQuantity = isAdmin,
  busy,
  onAdjust,
  onAdjustProduct,
  onImported,
  onError,
  onSuccess,
  onBusy,
  importUrl = '/api/kitchen/shipping-boxes/import',
  createProductUrl = '/api/kitchen/inventory-products',
  className = 'mt-4 mb-6 rounded-xl border border-gray-200 bg-white p-5',
}: KitchenShippingBoxInventoryProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ShippingBoxImportPreview | null>(null);
  const [newName, setNewName] = useState('');
  const [newStock, setNewStock] = useState('0');
  const [newNeed, setNewNeed] = useState('0');
  const rows = useMemo(() => inventoryTableRows(boxes, products), [boxes, products]);
  const groups = useMemo(() => groupInventoryRowsByCategory(rows), [rows]);
  const columnCount = canSetQuantity ? 5 : 4;

  const exportTable = async (kind: 'xlsx' | 'csv') => {
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.aoa_to_sheet(inventorySheetAoA(rows));
      const date = new Date().toISOString().slice(0, 10);
      if (kind === 'csv') {
        const csv = XLSX.utils.sheet_to_csv(sheet);
        downloadBlob(
          `inventory-products-${date}.csv`,
          new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }),
        );
        return;
      }
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, '產品庫存');
      XLSX.writeFile(workbook, `inventory-products-${date}.xlsx`);
    } catch {
      onError(bi('Could not export the table', '無法匯出表格'));
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !isAdmin) return;
    try {
      const matrix = await matrixFromSpreadsheet(file);
      setPreview(previewShippingBoxStockImport(matrix, boxes, products));
    } catch (error) {
      onError(error instanceof Error ? error.message : bi('Could not read the file', '無法讀取檔案'));
    }
  };

  const applyPreview = async () => {
    if (!preview || preview.error || busy) return;
    if (preview.changes.length === 0 && preview.additions.length === 0) return;
    onBusy(true);
    try {
      const res = await fetch(importUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shippingUpdates: preview.changes
            .filter((change) => change.kind === 'shipping_box')
            .map((change) => ({ boxId: change.key, quantity: change.toStock })),
          productUpdates: preview.changes
            .filter((change) => change.kind === 'custom')
            .map((change) => ({
              id: Number(change.key.slice(2)),
              quantity: change.toStock,
              needed: change.toNeed,
            })),
          productCreates: preview.additions.map((row) => ({
            name: row.name,
            quantity: row.stock,
            needed: row.needed,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError(data.error || bi('Could not update stock', '無法更新庫存'));
        return;
      }
      if (data.state) onImported(data.state);
      setPreview(null);
      const count = Number(data.appliedCount) || preview.changes.length + preview.additions.length;
      onSuccess(
        count > 0
          ? bi(`Updated ${count} inventory row(s)`, `已更新 ${count} 項庫存`)
          : bi('Stock already matched the file', '庫存與檔案相同，沒有改動'),
      );
    } finally {
      onBusy(false);
    }
  };

  const addProduct = async () => {
    if (!isAdmin || busy) return;
    onBusy(true);
    try {
      const res = await fetch(createProductUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName,
          quantity: newStock.trim() === '' ? 0 : Number(newStock),
          needed: newNeed.trim() === '' ? 0 : Number(newNeed),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError(data.error || bi('Could not add the product', '無法新增產品'));
        return;
      }
      if (data.state) onImported(data.state);
      setNewName('');
      setNewStock('0');
      setNewNeed('0');
      onSuccess(bi('Product added', '已新增產品'));
    } finally {
      onBusy(false);
    }
  };

  const canApply = preview != null && preview.error == null && (preview.changes.length > 0 || preview.additions.length > 0);

  return (
    <div className={className}>
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 mb-3">
        <div>
          <h3 className="font-semibold text-gray-900">{bi('Product inventory', '產品庫存')}</h3>
          <p className="text-xs text-gray-500 mt-1 max-w-3xl">
            {bi(
              'Rows are grouped by category, such as 紙箱 and 紗袋. Shipping boxes take Need from processing Nestiee orders. Other products have no order demand, so their Need is the number you enter (0 if blank). Shortfall = max(Need − Stock, 0). A file can add new product types. Products missing from the file are kept.',
              '列表按類別分組，例如紙箱一類、紗袋一類。物流外箱的「需要」來自處理中燕窩訂單。其他產品沒有訂單需求，需要是你填的數字（空白當作 0）。尚欠 = max(需要 − 庫存, 0)。檔案可以新增產品類型。檔案沒有的產品會保留，不會刪除。',
            )}
          </p>
        </div>
        <div className="flex flex-wrap gap-2 shrink-0">
          <button
            type="button"
            disabled={busy}
            onClick={() => void exportTable('xlsx')}
            className="min-h-[36px] px-3 py-1.5 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-40"
          >
            {BTN.exportExcel}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void exportTable('csv')}
            className="min-h-[36px] px-3 py-1.5 text-sm border border-gray-300 rounded-lg text-gray-700 hover:bg-gray-50 disabled:opacity-40"
          >
            {BTN.exportCsv}
          </button>
          {isAdmin && (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                className="min-h-[36px] px-3 py-1.5 text-sm rounded-lg bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-40"
              >
                {bi('Update from Excel / CSV', '以 Excel / CSV 更新')}
              </button>
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                className="hidden"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  void onFile(file);
                }}
              />
            </>
          )}
        </div>
      </div>

      {isAdmin && (
        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-end gap-2 mb-4">
          <label className="text-xs text-gray-600">
            {bi('Product type', '產品類型')}
            <input
              value={newName}
              onChange={(event) => setNewName(event.target.value)}
              className="mt-1 block w-full sm:w-48 px-3 py-2 border border-gray-300 rounded-lg text-sm"
              placeholder={bi('e.g. ribbon', '例如 絲帶')}
            />
          </label>
          <label className="text-xs text-gray-600">
            {bi('Stock', '庫存')}
            <input
              value={newStock}
              onChange={(event) => setNewStock(event.target.value)}
              inputMode="numeric"
              className="mt-1 block w-24 px-3 py-2 border border-gray-300 rounded-lg text-sm tabular-nums"
            />
          </label>
          <label className="text-xs text-gray-600">
            {bi('Need', '需要')}
            <input
              value={newNeed}
              onChange={(event) => setNewNeed(event.target.value)}
              inputMode="numeric"
              className="mt-1 block w-24 px-3 py-2 border border-gray-300 rounded-lg text-sm tabular-nums"
            />
          </label>
          <button
            type="button"
            disabled={busy || newName.trim() === ''}
            onClick={() => void addProduct()}
            className="min-h-[38px] px-3 py-2 text-sm border border-gray-300 rounded-lg text-gray-800 hover:bg-gray-50 disabled:opacity-40"
          >
            {bi('Add product', '新增產品')}
          </button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b">
              <th className="py-2 pr-3">{bi('Product type', '產品類型')}</th>
              <th className="py-2 pr-3 text-right">{bi('Stock', '庫存')}</th>
              <th className="py-2 pr-3 text-right">{bi('Need', '需要')}</th>
              <th className="py-2 pr-3 text-right">{bi('Shortfall', '尚欠')}</th>
              {canSetQuantity && <th className="py-2 text-right">{bi('Action', '操作')}</th>}
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => (
              <Fragment key={group.category}>
                <tr className="bg-gray-50 border-b border-gray-100">
                  <td
                    colSpan={columnCount}
                    className="py-2 pr-3 text-xs font-semibold tracking-wide text-gray-700"
                  >
                    {group.category}
                    <span className="ml-2 font-normal text-gray-400">{group.rows.length}</span>
                  </td>
                </tr>
                {group.rows.map((row) => (
                  <tr key={`${row.kind}-${row.key}`} className="border-b border-gray-50">
                    <td className="py-2 pr-3 text-gray-900">{row.label}</td>
                    <td className="py-2 pr-3 text-right font-medium tabular-nums">{row.stock}</td>
                    <td className="py-2 pr-3 text-right tabular-nums">{row.needed}</td>
                    <td className={`py-2 pr-3 text-right tabular-nums ${shortfallClass(row.shortfall)}`}>
                      {row.shortfall}
                    </td>
                    {canSetQuantity && (
                      <td className="py-2 text-right">
                        {row.kind === 'shipping_box' ? (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                              onAdjust({
                                boxId: row.key,
                                label: row.label,
                                quantity: row.stock,
                                needed: row.needed,
                              })
                            }
                            className="text-xs text-brand-600 hover:underline disabled:opacity-40"
                          >
                            設定
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const product = products.find((item) => `p-${item.id}` === row.key);
                              if (product && onAdjustProduct) {
                                onAdjustProduct(product);
                                return;
                              }
                              setNewName(row.label);
                              setNewStock(String(row.stock));
                              setNewNeed(String(row.needed));
                            }}
                            className="text-xs text-brand-600 hover:underline disabled:opacity-40"
                          >
                            設定
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {preview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="inventory-import-title"
            className="bg-white rounded-2xl shadow-xl w-full max-w-2xl p-6 max-h-[85vh] overflow-y-auto"
          >
            <h3 id="inventory-import-title" className="text-lg font-semibold mb-1">
              {bi('Review stock update', '確認庫存更新')}
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              {bi(
                'New product names will be added. Only the rows below will change. Products that are not in the file are kept.',
                '新的產品名稱會新增。只會改下面的列。檔案沒有的產品會保留。',
              )}
            </p>

            {preview.error === 'missing_columns' && (
              <p className="text-sm text-red-600 mb-4">
                {bi(
                  'The file needs a product-type column and a Stock 庫存 column. Nothing was changed.',
                  '檔案需要產品類型欄同「庫存」欄。沒有改動任何庫存。',
                )}
              </p>
            )}

            {preview.warnings.length > 0 && (
              <ul className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4 space-y-1">
                {preview.warnings.includes('need_ignored') && (
                  <li>
                    {bi(
                      'Need in the file is not applied to shipping boxes. Their Need still comes from processing orders. Other products store the Need from the file.',
                      '檔案裡的「需要」不會寫入物流外箱，外箱需要仍按處理中訂單計算。其他產品會儲存檔案裡的需要。',
                    )}
                  </li>
                )}
                {preview.warnings.includes('shortfall_ignored') && (
                  <li>
                    {bi(
                      'Shortfall in the file is not applied. It is recalculated as max(Need − Stock, 0).',
                      '檔案裡的「尚欠」不會寫入，會按 max(需要 − 庫存, 0) 重算。',
                    )}
                  </li>
                )}
                {preview.warnings.includes('cap_ignored') && (
                  <li>
                    {bi(
                      'A 上限 column was ignored. This table shows Shortfall 尚欠, not a maximum.',
                      '「上限」欄已略過。這個表顯示的是尚欠，不是上限。',
                    )}
                  </li>
                )}
              </ul>
            )}

            {preview.additions.length > 0 && (
              <div className="mb-4">
                <h4 className="text-sm font-medium text-gray-800 mb-1">{bi('New products', '新增產品')}</h4>
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-500 border-b">
                      <th className="py-2 pr-2">{bi('Product type', '產品類型')}</th>
                      <th className="py-2 pr-2 text-right">{bi('Stock', '庫存')}</th>
                      <th className="py-2 pr-2 text-right">{bi('Need', '需要')}</th>
                      <th className="py-2 text-right">{bi('Shortfall', '尚欠')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.additions.map((row) => (
                      <tr key={row.name} className="border-b border-gray-50">
                        <td className="py-2 pr-2">{row.name}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{row.stock}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{row.needed}</td>
                        <td className={`py-2 text-right tabular-nums ${shortfallClass(row.shortfall)}`}>
                          {row.shortfall}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {preview.changes.length > 0 ? (
              <div className="overflow-x-auto mb-4">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-500 border-b">
                      <th className="py-2 pr-2">{bi('Product type', '產品類型')}</th>
                      <th className="py-2 pr-2 text-right">{bi('Current stock', '目前庫存')}</th>
                      <th className="py-2 pr-2 text-right">{bi('New stock', '新庫存')}</th>
                      <th className="py-2 pr-2 text-right">{bi('Need', '需要')}</th>
                      <th className="py-2 text-right">{bi('Shortfall', '尚欠')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.changes.map((change) => (
                      <tr key={change.key} className="border-b border-gray-50">
                        <td className="py-2 pr-2">{change.label}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{change.fromStock}</td>
                        <td className="py-2 pr-2 text-right font-medium tabular-nums">{change.toStock}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">
                          {change.kind === 'custom' && change.fromNeed !== change.toNeed
                            ? `${change.fromNeed} → ${change.toNeed}`
                            : change.toNeed}
                        </td>
                        <td className={`py-2 text-right tabular-nums ${shortfallClass(change.shortfallAfter)}`}>
                          {change.shortfallAfter}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              preview.error == null && preview.additions.length === 0 && (
                <p className="text-sm text-gray-600 mb-4">
                  {bi('No stock numbers will change.', '沒有庫存數字需要更改。')}
                </p>
              )
            )}

            {preview.unchanged.length > 0 && (
              <div className="mb-4">
                <h4 className="text-sm font-medium text-gray-800 mb-1">{bi('Unchanged', '不會改動')}</h4>
                <ul className="text-sm text-gray-600 space-y-1">
                  {preview.unchanged.map((row) => (
                    <li key={row.key}>
                      {row.label}
                      <span className="text-gray-400">
                        {' '}
                        · {bi('Stock', '庫存')} {row.stock}
                        {' · '}
                        {row.reason === 'not_in_file'
                          ? bi('Not in the file — kept', '檔案沒有 — 保留')
                          : bi('Same stock', '庫存相同')}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {preview.skipped.length > 0 && (
              <div className="mb-4">
                <h4 className="text-sm font-medium text-gray-800 mb-1">{bi('Skipped rows', '略過的列')}</h4>
                <ul className="text-sm text-gray-600 space-y-1">
                  {preview.skipped.map((row) => (
                    <li key={`${row.rowNumber}-${row.label}`}>
                      {bi(`Row ${row.rowNumber}`, `第 ${row.rowNumber} 列`)} · {row.label} · {SKIP_REASON[row.reason]}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {preview.duplicateRows.length > 0 && (
              <p className="text-sm text-amber-800 mb-4">
                {bi(
                  `Repeated product on row ${preview.duplicateRows.join(', ')}. The later values are used.`,
                  `第 ${preview.duplicateRows.join('、')} 列重複同一產品，採用較後的數字。`,
                )}
              </p>
            )}

            <div className="flex justify-end gap-2">
              <button
                type="button"
                className="px-4 py-2 rounded-lg border"
                disabled={busy}
                onClick={() => setPreview(null)}
              >
                {BTN.cancel}
              </button>
              <button
                type="button"
                disabled={busy || !canApply}
                onClick={() => void applyPreview()}
                className="px-4 py-2 rounded-lg bg-brand-600 text-white disabled:opacity-40"
              >
                {bi('Apply stock update', '套用庫存更新')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
