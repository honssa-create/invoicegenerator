'use client';

import { useCallback, useEffect, useState } from 'react';
import type { KitchenCatalog, KitchenFormulas } from '@/lib/kitchen-catalog';
import { giftBoxQtyKey, uniqueCatalogId } from '@/lib/kitchen-catalog';
import {
  FINISHED_FLAVORS,
  finishedBomLine,
  finishedSkuLabel,
  parseFinishedSku,
  replaceGiftBoxBom,
  type BomLine,
} from '@/lib/kitchen-bom';
import { NESTIEE_ORDER_TYPE, ORDER_TYPES, WEDDING_GIFT_ORDER_TYPE } from '@/lib/orders';
import {
  type DeductionMaterialKind,
  type DeductionQtyBasis,
  type DeductionRule,
  type DeductionShortagePolicy,
  type DeductionTrigger,
} from '@/lib/deduction-rules';
import { bi } from '@/lib/ui-labels';

const inp = 'border border-gray-200 rounded px-1.5 py-0.5 text-xs bg-white';

const FLAVOR_LABEL: Record<string, string> = {
  osmanthus: '桂花',
  red_date: '紅棗',
  rock_sugar: '冰糖',
};

type ShipDraft = {
  order_type: string;
  trigger: DeductionTrigger;
  material_kind: DeductionMaterialKind;
  material_key: string;
  qty_basis: DeductionQtyBasis;
  quantity: number;
  shortage_policy: DeductionShortagePolicy;
  active: boolean;
};

function shipDraft(rule: DeductionRule): ShipDraft {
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
  formulas,
  setCatalog,
  setFormulas,
  onError,
  onSuccess,
}: {
  catalog: KitchenCatalog;
  formulas: KitchenFormulas;
  setCatalog: (next: KitchenCatalog) => void;
  setFormulas: (next: KitchenFormulas) => void;
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
}) {
  const [shipRules, setShipRules] = useState<DeductionRule[]>([]);
  const [shipDrafts, setShipDrafts] = useState<Record<number, ShipDraft>>({});

  const loadShipRules = useCallback(async () => {
    const res = await fetch('/api/kitchen/deduction-rules');
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Failed to load rules');
      return;
    }
    const next = (data.rules || []) as DeductionRule[];
    setShipRules(next);
    const mapped: Record<number, ShipDraft> = {};
    for (const rule of next) mapped[rule.id] = shipDraft(rule);
    setShipDrafts(mapped);
  }, [onError]);

  useEffect(() => {
    void loadShipRules();
  }, [loadShipRules]);

  const capacities = catalog.capacities.map((cap) => cap.id);
  const rawNames = catalog.rawMaterials.map((material) => material.name);

  const writeLines = (boxId: string, lines: BomLine[]) => {
    setFormulas({
      ...formulas,
      giftBoxBoms: replaceGiftBoxBom(formulas.giftBoxBoms, boxId, lines),
    });
  };

  const addBox = () => {
    const id = uniqueCatalogId('box', catalog.giftBoxTypes.map((box) => box.id));
    setCatalog({
      ...catalog,
      giftBoxTypes: [
        ...catalog.giftBoxTypes,
        { id, label: '', qtyKey: giftBoxQtyKey(id), sortOrder: catalog.giftBoxTypes.length, active: true },
      ],
    });
    writeLines(id, []);
  };

  const removeBox = (boxId: string) => {
    setCatalog({
      ...catalog,
      giftBoxTypes: catalog.giftBoxTypes.filter((box) => box.id !== boxId),
    });
    const nextBoms = { ...formulas.giftBoxBoms };
    delete nextBoms[boxId];
    setFormulas({ ...formulas, giftBoxBoms: nextBoms });
  };

  const saveShip = async (id: number | null, draft: ShipDraft) => {
    const res = await fetch(id == null ? '/api/kitchen/deduction-rules' : `/api/kitchen/deduction-rules/${id}`, {
      method: id == null ? 'POST' : 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(draft),
    });
    const data = await res.json();
    if (!res.ok) {
      onError(data.error || 'Save failed');
      return;
    }
    onSuccess(bi('Ship rule saved', '出貨扣料規則已儲存'));
    await loadShipRules();
  };

  const deleteShip = async (id: number) => {
    const res = await fetch(`/api/kitchen/deduction-rules/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      onError(data.error || 'Delete failed');
      return;
    }
    await loadShipRules();
  };

  return (
    <div className="space-y-3">
      <p className="text-[11px] text-gray-600 leading-relaxed">
        {bi(
          'One rule per gift box. Bottle size, flavor, and quantity are the gift-box BOM used when a box is packed. Saving the catalog writes that same list. Nestiee ship still deducts one of each ordered box and may go negative. Wedding ship no longer deducts finished bottles; wedding bottles leave 婚禮回禮 at 包裝完成. Outer carton size is calculated in code and is not a stored rule.',
          '每種禮盒一條規則。瓶容量、口味同數量就係包裝禮盒時用嘅禮盒配方，儲存設定會寫入同一份資料。Nestiee 出貨仍然按訂單禮盒數量扣除，庫存可以是負數。回禮出貨不再扣成品樽；回禮樽在包裝完成時扣婚禮回禮。外箱尺寸由程式計算，這裡沒有可編輯的箱規則。',
        )}
      </p>

      <div className="space-y-2 max-h-[min(32rem,65vh)] overflow-y-auto">
        {catalog.giftBoxTypes.map((box, boxIndex) => {
          const lines = formulas.giftBoxBoms[box.id] || [];
          return (
            <div key={box.id} className="border border-gray-100 rounded p-2">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <input
                  className={`${inp} min-w-[8rem] flex-1`}
                  value={box.label}
                  placeholder={box.id}
                  aria-label={bi('Gift box name', '禮盒名稱')}
                  onChange={(e) => {
                    const next = [...catalog.giftBoxTypes];
                    next[boxIndex] = { ...box, label: e.target.value };
                    setCatalog({ ...catalog, giftBoxTypes: next });
                  }}
                />
                <label className="flex items-center gap-1 text-[11px] text-gray-600">
                  <input
                    type="checkbox"
                    checked={box.active}
                    onChange={(e) => {
                      const next = [...catalog.giftBoxTypes];
                      next[boxIndex] = { ...box, active: e.target.checked };
                      setCatalog({ ...catalog, giftBoxTypes: next });
                    }}
                  />
                  {bi('Active', '啟用')}
                </label>
                <button type="button" className="text-[11px] text-red-600 hover:underline" onClick={() => removeBox(box.id)}>
                  {bi('Delete box', '刪除禮盒')}
                </button>
              </div>
              <table className="w-full border-collapse">
                <thead>
                  <tr className="text-[10px] text-gray-400">
                    <th className="pb-0.5 pr-1 text-left">{bi('Bottle size', '容量')}</th>
                    <th className="pb-0.5 pr-1 text-left">{bi('Flavor', '口味')}</th>
                    <th className="pb-0.5 pr-1 text-right w-16">{bi('Qty', '數量')}</th>
                    <th className="pb-0.5 w-6" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line, lineIndex) => {
                    const parsed = line.kind === 'finished' ? parseFinishedSku(line.sku) : null;
                    return (
                      <tr key={`${box.id}-${lineIndex}`}>
                        {line.kind === 'finished' && parsed ? (
                          <>
                            <td className="pr-1 py-0.5">
                              <select
                                className={`${inp} w-full`}
                                value={parsed.capacity}
                                aria-label={bi('Bottle size', '容量')}
                                onChange={(e) => {
                                  const next = [...lines];
                                  next[lineIndex] = finishedBomLine(e.target.value, parsed.flavor, line.qty);
                                  writeLines(box.id, next);
                                }}
                              >
                                {capacities.map((id) => (
                                  <option key={id} value={id}>{catalog.finishedLabels[`${id}|${parsed.flavor}`]?.split(' ')[0] || id}</option>
                                ))}
                              </select>
                            </td>
                            <td className="pr-1 py-0.5">
                              <select
                                className={`${inp} w-full`}
                                value={parsed.flavor}
                                aria-label={bi('Flavor', '口味')}
                                onChange={(e) => {
                                  const next = [...lines];
                                  next[lineIndex] = finishedBomLine(parsed.capacity, e.target.value, line.qty);
                                  writeLines(box.id, next);
                                }}
                              >
                                {FINISHED_FLAVORS.map((flavor) => (
                                  <option key={flavor} value={flavor}>{FLAVOR_LABEL[flavor] || flavor}</option>
                                ))}
                              </select>
                            </td>
                          </>
                        ) : line.kind === 'finished' ? (
                          <td className="pr-1 py-0.5" colSpan={2}>
                            <span className="text-[11px] text-gray-700">{finishedSkuLabel(line.sku)}</span>
                          </td>
                        ) : (
                          <td className="pr-1 py-0.5" colSpan={2}>
                            <select
                              className={`${inp} w-full`}
                              value={line.name}
                              aria-label={bi('Raw material', '原料')}
                              onChange={(e) => {
                                const next = [...lines];
                                next[lineIndex] = { kind: 'raw', name: e.target.value, qty: line.qty };
                                writeLines(box.id, next);
                              }}
                            >
                              {(rawNames.includes(line.name) ? rawNames : [line.name, ...rawNames]).map((name) => (
                                <option key={name} value={name}>{name}</option>
                              ))}
                            </select>
                          </td>
                        )}
                        <td className="pr-1 py-0.5">
                          <input
                            type="number"
                            min={0}
                            step="any"
                            className={`${inp} w-14 text-right`}
                            aria-label={bi('Quantity', '數量')}
                            value={line.qty}
                            onChange={(e) => {
                              const qty = Number(e.target.value) || 0;
                              const next = [...lines];
                              next[lineIndex] = line.kind === 'finished'
                                ? { kind: 'finished', sku: line.sku, qty }
                                : { kind: 'raw', name: line.name, qty };
                              writeLines(box.id, next);
                            }}
                          />
                        </td>
                        <td className="py-0.5">
                          <button
                            type="button"
                            className="text-[11px] text-red-600 hover:underline"
                            onClick={() => writeLines(box.id, lines.filter((_, index) => index !== lineIndex))}
                          >
                            ×
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <button
                type="button"
                className="text-[11px] text-brand-600 hover:underline mt-1"
                onClick={() => {
                  const capacity = capacities[0] || '45g';
                  writeLines(box.id, [...lines, finishedBomLine(capacity, 'osmanthus', 1)]);
                }}
              >
                {bi('+ Add bottle', '+ 加樽')}
              </button>
            </div>
          );
        })}
      </div>
      <button type="button" className="text-[11px] text-brand-600 hover:underline" onClick={addBox}>
        {bi('+ Add gift box', '+ 新增禮盒')}
      </button>

      <div className="border-t border-gray-100 pt-2 space-y-1">
        <div className="font-semibold text-gray-800 text-xs">{bi('When an order deducts stock', '訂單幾時扣庫存')}</div>
        <p className="text-[11px] text-gray-500">
          {bi(
            'Nestiee deducts the ordered gift boxes on ship and may go negative. Wedding ship does not deduct finished bottles. Wedding bottles leave 婚禮回禮 at 包裝完成. Saving an order does not deduct raw materials.',
            'Nestiee 出貨時扣訂單上的禮盒，可以負數。回禮出貨不扣成品樽。回禮在包裝完成時扣婚禮回禮庫存。儲存訂單不會扣原料。',
          )}
        </p>
        <ul className="text-[11px] text-gray-700 space-y-1">
          {shipRules.map((rule) => {
            const draft = shipDrafts[rule.id] || shipDraft(rule);
            const lockedQty = rule.order_type === WEDDING_GIFT_ORDER_TYPE || rule.order_type === NESTIEE_ORDER_TYPE;
            return (
              <li key={rule.id} className="flex flex-wrap items-center gap-1 border border-gray-100 rounded px-1 py-1">
                <select
                  className={inp}
                  value={draft.order_type}
                  onChange={(e) => setShipDrafts((prev) => ({ ...prev, [rule.id]: { ...draft, order_type: e.target.value } }))}
                >
                  {ORDER_TYPES.map((type) => (
                    <option key={type} value={type}>{type}</option>
                  ))}
                </select>
                <span>{draft.trigger === 'on_ship' ? bi('On ship', '出貨') : bi('On stew', '燉製完成')}</span>
                <span>
                  {draft.material_kind === 'gift_box'
                    ? bi('gift boxes', '禮盒')
                    : draft.material_kind === 'finished'
                      ? bi('finished bottles', '成品樽')
                      : draft.material_key}
                </span>
                <span>×{draft.quantity}</span>
                <select
                  className={inp}
                  value={draft.shortage_policy}
                  aria-label={bi('If short', '不足時')}
                  onChange={(e) =>
                    setShipDrafts((prev) => ({
                      ...prev,
                      [rule.id]: { ...draft, shortage_policy: e.target.value as DeductionShortagePolicy },
                    }))
                  }
                >
                  <option value="allow_negative">{bi('Allow negative', '允許負數')}</option>
                  <option value="block">{bi('Block', '阻止')}</option>
                </select>
                <button
                  type="button"
                  className="text-[11px] text-brand-600 hover:underline"
                  onClick={() => void saveShip(rule.id, lockedQty ? { ...draft, quantity: rule.quantity } : draft)}
                >
                  {bi('Save', '儲存')}
                </button>
                <button type="button" className="text-[11px] text-red-600 hover:underline" onClick={() => void deleteShip(rule.id)}>
                  {bi('Delete', '刪除')}
                </button>
              </li>
            );
          })}
        </ul>
        <button
          type="button"
          className="text-[11px] text-brand-600 hover:underline"
          onClick={() =>
            void saveShip(null, {
              order_type: NESTIEE_ORDER_TYPE,
              trigger: 'on_ship',
              material_kind: 'gift_box',
              material_key: '*',
              qty_basis: 'per_box',
              quantity: 1,
              shortage_policy: 'allow_negative',
              active: true,
            })
          }
        >
          {bi('+ Add ship rule', '+ 新增出貨規則')}
        </button>
      </div>
    </div>
  );
}
