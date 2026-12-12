'use client';

import { useCallback, useEffect, useState } from 'react';
import { ORDER_TYPES } from '@/lib/orders';
import type { KitchenCatalog } from '@/lib/kitchen';
import { finishedSkuLabelFromCatalog, finishedSkusFromCatalog } from '@/lib/kitchen-catalog';
import {
  type DeductionMaterialKind,
  type DeductionQtyBasis,
  type DeductionRule,
  type DeductionShortagePolicy,
  type DeductionTrigger,
} from '@/lib/deduction-rules';
import { bi } from '@/lib/ui-labels';

const inp = 'border border-gray-200 rounded px-1.5 py-0.5 text-xs bg-white';

type Draft = {
  order_type: string;
  trigger: DeductionTrigger;
  material_kind: DeductionMaterialKind;
  material_key: string;
  qty_basis: DeductionQtyBasis;
  quantity: number;
  shortage_policy: DeductionShortagePolicy;
  active: boolean;
};

const EMPTY: Draft = {
  order_type: ORDER_TYPES[0],
  trigger: 'on_ship',
  material_kind: 'gift_box',
  material_key: '*',
  qty_basis: 'per_box',
  quantity: 1,
  shortage_policy: 'allow_negative',
  active: true,
};

function draftFromRule(rule: DeductionRule): Draft {
  return {
    order_type: rule.order_type,
    trigger: rule.trigger,
    material_kind: rule.material_kind,
    material_key: rule.material_key,
    qty_basis: rule.qty_basis,
    quantity: rule.quantity,
    shortage_policy: rule.shortage_policy,
    active: rule.active,
  };
}

export default function DeductionRulesPanel({
  catalog,
  onError,
  onSuccess,
}: {
  catalog: KitchenCatalog;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}) {
  const [rules, setRules] = useState<DeductionRule[]>([]);
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [creating, setCreating] = useState<Draft | null>(null);
  const [previewId, setPreviewId] = useState('');
  const [previewLines, setPreviewLines] = useState<
    { when: string; material: string; quantity: number; shortagePolicy: string }[] | null
  >(null);
  const [previewMeta, setPreviewMeta] = useState('');

  const load = useCallback(async () => {
    const res = await fetch('/api/kitchen/deduction-rules');
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Failed to load rules');
      return;
    }
    const next = (data.rules || []) as DeductionRule[];
    setRules(next);
    const mapped: Record<number, Draft> = {};
    for (const rule of next) mapped[rule.id] = draftFromRule(rule);
    setDrafts(mapped);
  }, [onError]);

  useEffect(() => {
    void load();
  }, [load]);

  const materialOptions = (kind: DeductionMaterialKind): { value: string; label: string }[] => {
    const all = { value: '*', label: kind === 'gift_box' ? 'All gift boxes on the order' : 'All finished bottles on the order' };
    if (kind === 'gift_box') {
      return [all, ...catalog.giftBoxTypes.map((box) => ({ value: box.id, label: box.label || box.id }))];
    }
    if (kind === 'raw') {
      return catalog.rawMaterials.map((material) => ({ value: material.name, label: material.name }));
    }
    return [
      all,
      ...finishedSkusFromCatalog(catalog).map((sku) => ({
        value: sku,
        label: finishedSkuLabelFromCatalog(sku, catalog) || sku,
      })),
    ];
  };

  const save = async (id: number | null, draft: Draft) => {
    const payload = { ...draft, material_key: draft.material_key.trim() || '*' };
    const res = await fetch(id == null ? '/api/kitchen/deduction-rules' : `/api/kitchen/deduction-rules/${id}`, {
      method: id == null ? 'POST' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Save failed');
      return;
    }
    setCreating(null);
    onSuccess(bi('Deduction rule saved', '扣料規則已儲存'));
    await load();
  };

  const remove = async (id: number) => {
    const res = await fetch(`/api/kitchen/deduction-rules/${id}`, { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      onError(data.error || 'Delete failed');
      return;
    }
    await load();
  };

  const preview = async () => {
    const orderId = Number(previewId);
    if (!Number.isFinite(orderId) || orderId <= 0) {
      onError(bi('Enter an order id', '請輸入訂單編號'));
      return;
    }
    const res = await fetch(`/api/kitchen/deduction-rules/preview?orderId=${orderId}`);
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Preview failed');
      setPreviewLines(null);
      return;
    }
    setPreviewMeta(`${data.preview.orderType || '—'} · PO# ${data.preview.poNumber || '—'}`);
    setPreviewLines(data.preview.lines || []);
  };

  const renderEditor = (draft: Draft, onChange: (next: Draft) => void, onSave: () => void, onCancel?: () => void) => (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-1 items-end">
      <label className="block">
        <span className="text-[10px] text-gray-500">Order type</span>
        <select className={`${inp} w-full`} value={draft.order_type} onChange={(e) => onChange({ ...draft, order_type: e.target.value })}>
          {ORDER_TYPES.map((type) => (
            <option key={type} value={type}>{type}</option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-[10px] text-gray-500">{bi('When', '何時扣')}</span>
        <select
          className={`${inp} w-full`}
          value={draft.trigger}
          onChange={(e) => {
            const trigger = e.target.value as DeductionTrigger;
            const material_kind = trigger === 'on_ship' && draft.material_kind === 'raw' ? 'finished' : draft.material_kind;
            onChange({ ...draft, trigger, material_kind });
          }}
        >
          <option value="on_ship">{bi('On ship', '出貨時')}</option>
          <option value="on_stew_complete">{bi('On stew complete', '燉製完成時')}</option>
        </select>
      </label>
      <label className="block">
        <span className="text-[10px] text-gray-500">{bi('Material', '物料')}</span>
        <select
          className={`${inp} w-full`}
          value={draft.material_kind}
          onChange={(e) => {
            const material_kind = e.target.value as DeductionMaterialKind;
            const trigger = material_kind === 'raw' ? 'on_stew_complete' : draft.trigger;
            const material_key = material_kind === 'raw' ? (catalog.rawMaterials[0]?.name || '') : '*';
            onChange({ ...draft, material_kind, trigger, material_key });
          }}
        >
          <option value="gift_box">{bi('Gift boxes', '禮盒')}</option>
          <option value="finished">{bi('Finished bottles', '成品樽')}</option>
          <option value="raw">{bi('Raw material', '原料')}</option>
        </select>
      </label>
      <label className="block">
        <span className="text-[10px] text-gray-500">{bi('Which', '哪一項')}</span>
        <select className={`${inp} w-full`} value={draft.material_key} onChange={(e) => onChange({ ...draft, material_key: e.target.value })}>
          {materialOptions(draft.material_kind).map((option) => (
            <option key={option.value} value={option.value}>{option.label}</option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-[10px] text-gray-500">{bi('Quantity basis', '數量基準')}</span>
        <select className={`${inp} w-full`} value={draft.qty_basis} onChange={(e) => onChange({ ...draft, qty_basis: e.target.value as DeductionQtyBasis })}>
          <option value="per_bottle">{bi('Per bottle', '每樽')}</option>
          <option value="per_box">{bi('Per box', '每盒')}</option>
          <option value="per_order">{bi('Per order', '每張訂單')}</option>
        </select>
      </label>
      <label className="block">
        <span className="text-[10px] text-gray-500">{bi('Quantity', '數量')}</span>
        <input
          className={`${inp} w-full`}
          type="number"
          min={0}
          step="0.01"
          value={draft.quantity}
          onChange={(e) => onChange({ ...draft, quantity: Number(e.target.value) })}
        />
      </label>
      <label className="block">
        <span className="text-[10px] text-gray-500">{bi('If short', '不足時')}</span>
        <select
          className={`${inp} w-full`}
          value={draft.shortage_policy}
          onChange={(e) => onChange({ ...draft, shortage_policy: e.target.value as DeductionShortagePolicy })}
        >
          <option value="block">{bi('Block', '阻止')}</option>
          <option value="allow_negative">{bi('Allow negative', '允許負數')}</option>
        </select>
      </label>
      <div className="flex items-center gap-2">
        <label className="flex items-center gap-1 text-[11px] text-gray-600">
          <input type="checkbox" checked={draft.active} onChange={(e) => onChange({ ...draft, active: e.target.checked })} />
          {bi('Active', '啟用')}
        </label>
        <button type="button" className="text-[11px] text-brand-600 hover:underline" onClick={onSave}>
          {bi('Save', '儲存')}
        </button>
        {onCancel && (
          <button type="button" className="text-[11px] text-gray-500 hover:underline" onClick={onCancel}>
            {bi('Cancel', '取消')}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-gray-600 leading-relaxed">
        {bi(
          'Each row says what an order deducts, and when. Gift boxes and finished bottles deduct on ship. Raw materials deduct only when stewing completes — saving an order does not touch them. Stew formulas already consume the recipe. A stew rule here is extra. New rules apply the next time that trigger happens. Orders that already shipped are not deducted again.',
          '每一列寫明訂單扣什麼、何時扣。禮盒和成品樽在出貨時扣。原料只在燉製完成時扣，儲存訂單不會扣原料。燉製配方已經扣食譜用量，這裡的燉製規則是額外扣料。新規則只在之後的出貨或完成燉製時生效，已出貨的訂單不會再扣一次。',
        )}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="text-[10px] text-gray-400 uppercase">
              <th className="pb-1 pr-2">{bi('Order type', '訂單類型')}</th>
              <th className="pb-1 pr-2">{bi('When', '何時')}</th>
              <th className="pb-1 pr-2">{bi('Material', '物料')}</th>
              <th className="pb-1 pr-2">{bi('Basis', '基準')}</th>
              <th className="pb-1 pr-2">{bi('Qty', '數量')}</th>
              <th className="pb-1 pr-2">{bi('If short', '不足時')}</th>
              <th className="pb-1" />
            </tr>
          </thead>
          <tbody>
            {rules.map((rule) => {
              const draft = drafts[rule.id] || draftFromRule(rule);
              return (
                <tr key={rule.id} className="border-t border-gray-100 align-top">
                  <td className="py-1 pr-2" colSpan={7}>
                    {renderEditor(
                      draft,
                      (next) => setDrafts((prev) => ({ ...prev, [rule.id]: next })),
                      () => void save(rule.id, draft),
                    )}
                    <button type="button" className="text-[11px] text-red-600 hover:underline mt-1" onClick={() => void remove(rule.id)}>
                      {bi('Delete rule', '刪除規則')}
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {creating ? (
        <div className="border border-dashed border-gray-200 rounded p-2">
          {renderEditor(creating, setCreating, () => void save(null, creating), () => setCreating(null))}
        </div>
      ) : (
        <button type="button" className="text-[11px] text-brand-600 hover:underline" onClick={() => setCreating({ ...EMPTY })}>
          {bi('+ Add rule', '+ 新增規則')}
        </button>
      )}
      <div className="border-t border-gray-100 pt-2 space-y-1">
        <div className="font-semibold text-gray-800">{bi('Preview one order', '預覽一張訂單')}</div>
        <p className="text-[11px] text-gray-500">
          {bi('Read only. Shows what the next ship or stew completion would deduct. Nothing is saved.', '只讀。顯示下次出貨或完成燉製會扣的數量，不會寫入庫存。')}
        </p>
        <div className="flex items-center gap-2">
          <input
            className={`${inp} w-28`}
            inputMode="numeric"
            placeholder={bi('Order id', '訂單 id')}
            value={previewId}
            onChange={(e) => setPreviewId(e.target.value)}
          />
          <button type="button" className="text-[11px] text-brand-600 hover:underline" onClick={() => void preview()}>
            {bi('Preview', '預覽')}
          </button>
        </div>
        {previewLines && (
          <div className="text-[11px] text-gray-700">
            <div className="text-gray-500">{previewMeta}</div>
            {previewLines.length === 0 ? (
              <div>{bi('Nothing left to deduct for the active rules.', '按現有規則，沒有尚待扣除的數量。')}</div>
            ) : (
              <ul className="list-disc pl-4">
                {previewLines.map((line, index) => (
                  <li key={`${line.when}-${line.material}-${index}`}>
                    {line.when === 'on_ship' ? bi('On ship', '出貨時') : bi('On stew complete', '燉製完成時')}
                    {' · '}
                    {line.material}
                    {' · '}
                    {line.quantity}
                    {' · '}
                    {line.shortagePolicy === 'block' ? bi('block', '阻止') : bi('allow negative', '允許負數')}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
