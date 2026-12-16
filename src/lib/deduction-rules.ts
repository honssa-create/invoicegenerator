import { NESTIEE_ORDER_TYPE, WEDDING_GIFT_ORDER_TYPE } from './orders';

export type DeductionTrigger = 'on_ship' | 'on_stew_complete';
export type DeductionMaterialKind = 'gift_box' | 'finished' | 'raw';
export type DeductionQtyBasis = 'per_bottle' | 'per_box' | 'per_order';
export type DeductionShortagePolicy = 'block' | 'allow_negative';

export type DeductionRule = {
  id: number;
  order_type: string;
  trigger: DeductionTrigger;
  material_kind: DeductionMaterialKind;
  /** '*' means every gift box or finished bottle the order already needs. */
  material_key: string;
  qty_basis: DeductionQtyBasis;
  quantity: number;
  shortage_policy: DeductionShortagePolicy;
  active: boolean;
};

export type DeductionNeed = {
  needKey: string;
  remaining: number;
  label: string;
};

export type PlannedDeduction = {
  needKey: string;
  kind: DeductionMaterialKind;
  materialKey: string;
  /** Units removed from stock. */
  stockQty: number;
  /** Units recorded so the same order units are not deducted again. */
  fulfillQty: number;
  shortagePolicy: DeductionShortagePolicy;
  label: string;
  ruleId: number;
};

export type DeductionRuleInput = {
  order_type: string;
  trigger: DeductionTrigger;
  material_kind: DeductionMaterialKind;
  material_key?: string;
  qty_basis: DeductionQtyBasis;
  quantity: number;
  shortage_policy: DeductionShortagePolicy;
  active?: boolean;
};

/** The two deductions the kitchen already performs. Quantity 1 keeps that behavior. */
export const SEEDED_DEDUCTION_RULES: DeductionRuleInput[] = [
  {
    order_type: NESTIEE_ORDER_TYPE,
    trigger: 'on_ship',
    material_kind: 'gift_box',
    material_key: '*',
    qty_basis: 'per_box',
    quantity: 1,
    shortage_policy: 'allow_negative',
    active: true,
  },
  {
    order_type: WEDDING_GIFT_ORDER_TYPE,
    trigger: 'on_ship',
    material_kind: 'finished',
    material_key: '*',
    qty_basis: 'per_bottle',
    quantity: 1,
    shortage_policy: 'block',
    active: true,
  },
];

const TRIGGERS = new Set<DeductionTrigger>(['on_ship', 'on_stew_complete']);
const KINDS = new Set<DeductionMaterialKind>(['gift_box', 'finished', 'raw']);
const BASES = new Set<DeductionQtyBasis>(['per_bottle', 'per_box', 'per_order']);
const POLICIES = new Set<DeductionShortagePolicy>(['block', 'allow_negative']);

export function validateDeductionRule(input: DeductionRuleInput): string | null {
  const orderType = input.order_type.trim();
  if (!orderType) return 'Order type is required';
  if (!TRIGGERS.has(input.trigger)) return 'Deduct on ship or when stewing completes';
  if (!KINDS.has(input.material_kind)) return 'Pick a material';
  if (!BASES.has(input.qty_basis)) return 'Pick a quantity basis';
  if (!POLICIES.has(input.shortage_policy)) return 'Pick a shortage policy';
  const quantity = Number(input.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0) return 'Quantity must be greater than 0';
  const key = (input.material_key ?? '*').trim() || '*';
  if (input.material_kind === 'raw' && input.trigger !== 'on_stew_complete') {
    return 'Raw materials deduct only when stewing completes';
  }
  if (input.material_kind === 'raw' && key === '*') {
    return 'Pick one raw material. Stew formulas already consume the recipe.';
  }
  if (input.qty_basis === 'per_order' && key === '*') {
    return 'A per-order rule needs one material';
  }
  if (input.trigger === 'on_ship' && input.material_kind === 'raw') {
    return 'Raw materials deduct only when stewing completes';
  }
  return null;
}

function positiveQty(quantity: number): number {
  const n = Number(quantity);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n;
}

function fulfilledOf(fulfilledByKey: Record<string, number> | undefined, key: string): number {
  return Math.max(0, Math.floor(Number(fulfilledByKey?.[key]) || 0));
}

/**
 * What an on-ship rule set removes. Wildcard rows expand to the order's remaining
 * gift boxes or bottles. A specific material replaces the wildcard for that key
 * so the same box is not deducted twice.
 */
export function planShipDeductions(args: {
  rules: DeductionRule[];
  giftNeeds: DeductionNeed[];
  bottleNeeds: DeductionNeed[];
  fulfilledByKey?: Record<string, number>;
}): PlannedDeduction[] {
  const rules = args.rules.filter((rule) => rule.active && rule.trigger === 'on_ship' && rule.material_kind !== 'raw');
  const out = new Map<string, PlannedDeduction>();

  const expand = (
    kind: 'gift_box' | 'finished',
    basis: 'per_box' | 'per_bottle',
    prefix: 'gift:' | 'bottle:',
    needs: DeductionNeed[],
  ) => {
    const matching = rules.filter((rule) => rule.material_kind === kind && rule.qty_basis === basis);
    const ordered = [
      ...matching.filter((rule) => rule.material_key === '*'),
      ...matching.filter((rule) => rule.material_key !== '*'),
    ];
    for (const rule of ordered) {
      const selected =
        rule.material_key === '*'
          ? needs
          : needs.filter((need) => need.needKey === `${prefix}${rule.material_key}`);
      for (const need of selected) {
        const orderQty = Math.max(0, Math.floor(Number(need.remaining) || 0));
        if (orderQty <= 0) {
          out.delete(need.needKey);
          continue;
        }
        const multiplier = positiveQty(rule.quantity);
        if (multiplier <= 0) continue;
        out.set(need.needKey, {
          needKey: need.needKey,
          kind,
          materialKey: need.needKey.slice(prefix.length),
          stockQty: orderQty * multiplier,
          fulfillQty: orderQty,
          shortagePolicy: rule.shortage_policy,
          label: need.label,
          ruleId: rule.id,
        });
      }
    }
  };

  expand('gift_box', 'per_box', 'gift:', args.giftNeeds);
  expand('finished', 'per_bottle', 'bottle:', args.bottleNeeds);

  for (const rule of rules.filter((rule) => rule.qty_basis === 'per_order' && rule.material_key !== '*')) {
    const needKey = `rule:${rule.id}`;
    const target = positiveQty(rule.quantity);
    const already = fulfilledOf(args.fulfilledByKey, needKey);
    const stockQty = Math.max(0, target - already);
    if (stockQty <= 0) continue;
    out.set(needKey, {
      needKey,
      kind: rule.material_kind,
      materialKey: rule.material_key,
      stockQty,
      fulfillQty: stockQty,
      shortagePolicy: rule.shortage_policy,
      label: rule.material_key,
      ruleId: rule.id,
    });
  }

  return Array.from(out.values());
}

/** Extra stock removed when a linked prep finishes. Does not repeat on-ship rules or recipe raw. */
export function planStewDeductions(args: {
  rules: DeductionRule[];
  stewBottles: number;
  stewGiftBoxes: number;
  fulfilledByKey?: Record<string, number>;
}): PlannedDeduction[] {
  const bottles = Math.max(0, Math.floor(args.stewBottles));
  const boxes = Math.max(0, Math.floor(args.stewGiftBoxes));
  const out: PlannedDeduction[] = [];
  for (const rule of args.rules) {
    if (!rule.active || rule.trigger !== 'on_stew_complete') continue;
    if (rule.material_kind === 'raw' && rule.material_key === '*') continue;
    if (rule.material_key === '*' ) continue;
    let units = 1;
    if (rule.qty_basis === 'per_bottle') units = bottles;
    else if (rule.qty_basis === 'per_box') units = boxes;
    if (units <= 0) continue;
    const target = units * positiveQty(rule.quantity);
    const needKey = `stew-rule:${rule.id}`;
    const already = fulfilledOf(args.fulfilledByKey, needKey);
    const stockQty = Math.max(0, target - already);
    if (stockQty <= 0) continue;
    out.push({
      needKey,
      kind: rule.material_kind,
      materialKey: rule.material_key,
      stockQty,
      fulfillQty: stockQty,
      shortagePolicy: rule.shortage_policy,
      label: rule.material_key,
      ruleId: rule.id,
    });
  }
  return out;
}
