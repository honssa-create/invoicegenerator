'use client';

import { useRef, useState } from 'react';
import { BTN, bi } from '@/lib/ui-labels';
import type { KitchenState, ShippingBoxRow } from '@/lib/kitchen';
import {
  previewShippingBoxStockImport,
  shippingBoxInventoryRows,
  shippingBoxSheetAoA,
  type ShippingBoxImportPreview,
  type ShippingBoxImportSkipReason,
} from '@/lib/shipping-box-inventory';

type KitchenShippingBoxInventoryProps = {
  boxes: ShippingBoxRow[];
  isAdmin: boolean;
  busy: boolean;
  onAdjust: (box: ShippingBoxRow) => void;
  onImported: (state: KitchenState) => void;
  onError: (message: string) => void;
  onSuccess: (message: string) => void;
  onBusy: (busy: boolean) => void;
};

function shortfallClass(shortfall: number): string {
  return shortfall > 0 ? 'text-red-600 font-semibold' : 'text-green-700';
}

const SKIP_REASON: Record<ShippingBoxImportSkipReason, string> = {
  unknown_box: bi('Unknown box type — skipped', '未能對應的箱型 — 略過'),
  blank_stock: bi('Blank stock — left unchanged', '庫存空白 — 不改'),
  invalid_stock: bi('Stock must be a whole number ≥ 0 — skipped', '庫存須為 0 或正整數 — 略過'),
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
  isAdmin,
  busy,
  onAdjust,
  onImported,
  onError,
  onSuccess,
  onBusy,
}: KitchenShippingBoxInventoryProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ShippingBoxImportPreview | null>(null);
  const rows = shippingBoxInventoryRows(boxes);

  const exportTable = async (kind: 'xlsx' | 'csv') => {
    try {
      const XLSX = await import('xlsx');
      const sheet = XLSX.utils.aoa_to_sheet(shippingBoxSheetAoA(rows));
      const date = new Date().toISOString().slice(0, 10);
      if (kind === 'csv') {
        const csv = XLSX.utils.sheet_to_csv(sheet);
        downloadBlob(
          `shipping-boxes-${date}.csv`,
          new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' }),
        );
        return;
      }
      const workbook = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook, sheet, '物流外箱');
      XLSX.writeFile(workbook, `shipping-boxes-${date}.xlsx`);
    } catch {
      onError(bi('Could not export the table', '無法匯出表格'));
    }
  };

  const onFile = async (file: File | undefined) => {
    if (!file || !isAdmin) return;
    try {
      const matrix = await matrixFromSpreadsheet(file);
      setPreview(previewShippingBoxStockImport(matrix, boxes));
    } catch (error) {
      onError(error instanceof Error ? error.message : bi('Could not read the file', '無法讀取檔案'));
    }
  };

  const applyPreview = async () => {
    if (!preview || preview.error || preview.changes.length === 0 || busy) return;
    onBusy(true);
    try {
      const res = await fetch('/api/kitchen/shipping-boxes/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updates: preview.changes.map((change) => ({ boxId: change.boxId, quantity: change.to })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError(data.error || bi('Could not update stock', '無法更新庫存'));
        return;
      }
      if (data.state) onImported(data.state);
      setPreview(null);
      const count = Array.isArray(data.applied) ? data.applied.length : preview.changes.length;
      onSuccess(
        count > 0
          ? bi(`Updated ${count} shipping box stock row(s)`, `已更新 ${count} 種物流外箱庫存`)
          : bi('Stock already matched the file', '庫存與檔案相同，沒有改動'),
      );
    } finally {
      onBusy(false);
    }
  };

  return (
    <div className="mt-4 mb-6 rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex flex-col lg:flex-row lg:items-start lg:justify-between gap-3 mb-3">
        <div>
          <h3 className="font-semibold text-gray-900">{bi('Shipping outer boxes', '物流外箱')}</h3>
          <p className="text-xs text-gray-500 mt-1 max-w-3xl">
            {bi(
              'Need comes from processing Nestiee orders. Shortfall = max(Need − Stock, 0). Excel / CSV import updates Stock only. Box types missing from the file stay as they are.',
              '需要來自處理中燕窩訂單。尚欠 = max(需要 − 庫存, 0)。Excel / CSV 只更新庫存。檔案沒有的箱型會保留，不會刪除。',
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

      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-left text-gray-500 border-b">
              <th className="py-2 pr-3">{bi('Box type', '箱型')}</th>
              <th className="py-2 pr-3 text-right">{bi('Stock', '庫存')}</th>
              <th className="py-2 pr-3 text-right">{bi('Need', '需要')}</th>
              <th className="py-2 pr-3 text-right">{bi('Shortfall', '尚欠')}</th>
              {isAdmin && <th className="py-2 text-right">Admin</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.boxId} className="border-b border-gray-50">
                <td className="py-2 pr-3 text-gray-900">{row.label}</td>
                <td className="py-2 pr-3 text-right font-medium tabular-nums">{row.stock}</td>
                <td className="py-2 pr-3 text-right tabular-nums">{row.needed}</td>
                <td className={`py-2 pr-3 text-right tabular-nums ${shortfallClass(row.shortfall)}`}>
                  {row.shortfall}
                </td>
                {isAdmin && (
                  <td className="py-2 text-right">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        onAdjust({
                          boxId: row.boxId,
                          label: row.label,
                          quantity: row.stock,
                          needed: row.needed,
                        })
                      }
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

      {preview && (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="shipping-box-import-title"
            className="bg-white rounded-2xl shadow-xl w-full max-w-2xl p-6 max-h-[85vh] overflow-y-auto"
          >
            <h3 id="shipping-box-import-title" className="text-lg font-semibold mb-1">
              {bi('Review stock update', '確認庫存更新')}
            </h3>
            <p className="text-sm text-gray-600 mb-4">
              {bi(
                'Only the stock numbers below will change. Box types that are not in the file are kept. Need stays calculated from processing orders.',
                '只會改下面的庫存。檔案沒有的箱型會保留。需要仍然按處理中訂單計算。',
              )}
            </p>

            {preview.error === 'missing_columns' && (
              <p className="text-sm text-red-600 mb-4">
                {bi(
                  'The file needs a box-type column and a Stock 庫存 column. Nothing was changed.',
                  '檔案需要箱型欄同「庫存」欄。沒有改動任何庫存。',
                )}
              </p>
            )}

            {preview.warnings.length > 0 && (
              <ul className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 mb-4 space-y-1">
                {preview.warnings.includes('need_ignored') && (
                  <li>{bi('Need in the file is not applied.', '檔案裡的「需要」不會寫入。')}</li>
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

            {preview.changes.length > 0 ? (
              <div className="overflow-x-auto mb-4">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-gray-500 border-b">
                      <th className="py-2 pr-2">{bi('Box type', '箱型')}</th>
                      <th className="py-2 pr-2 text-right">{bi('Current stock', '目前庫存')}</th>
                      <th className="py-2 pr-2 text-right">{bi('New stock', '新庫存')}</th>
                      <th className="py-2 pr-2 text-right">{bi('Need', '需要')}</th>
                      <th className="py-2 text-right">{bi('Shortfall', '尚欠')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.changes.map((change) => (
                      <tr key={change.boxId} className="border-b border-gray-50">
                        <td className="py-2 pr-2">{change.label}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{change.from}</td>
                        <td className="py-2 pr-2 text-right font-medium tabular-nums">{change.to}</td>
                        <td className="py-2 pr-2 text-right tabular-nums">{change.needed}</td>
                        <td className={`py-2 text-right tabular-nums ${shortfallClass(change.shortfallAfter)}`}>
                          {change.shortfallAfter}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              preview.error == null && (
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
                    <li key={row.boxId}>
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
                  `Repeated box on row ${preview.duplicateRows.join(', ')}. The later stock is used.`,
                  `第 ${preview.duplicateRows.join('、')} 列重複同一箱型，採用較後的庫存。`,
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
                disabled={busy || preview.error != null || preview.changes.length === 0}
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
