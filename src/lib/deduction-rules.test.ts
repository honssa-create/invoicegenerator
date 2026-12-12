import { describe, expect, it } from 'vitest';
import { NESTIEE_ORDER_TYPE, WEDDING_GIFT_ORDER_TYPE } from './orders';
import {
  SEEDED_DEDUCTION_RULES,
  planShipDeductions,
  planStewDeductions,
  validateDeductionRule,
  type DeductionRule,
} from './deduction-rules';

function rule(partial: Partial<DeductionRule> & Pick<DeductionRule, 'id' | 'order_type' | 'material_kind' | 'qty_basis'>): DeductionRule {
  return {
    trigger: 'on_ship',
    material_key: '*',
    quantity: 1,
    shortage_policy: 'block',
    active: true,
    ...partial,
  };
}

describe('deduction rules', () => {
  it('seeds the two ship rules the kitchen already runs', () => {
    expect(SEEDED_DEDUCTION_RULES).toEqual([
      expect.objectContaining({
        order_type: NESTIEE_ORDER_TYPE,
        trigger: 'on_ship',
        material_kind: 'gift_box',
        qty_basis: 'per_box',
        quantity: 1,
        shortage_policy: 'allow_negative',
      }),
      expect.objectContaining({
        order_type: WEDDING_GIFT_ORDER_TYPE,
        trigger: 'on_ship',
        material_kind: 'finished',
        qty_basis: 'per_bottle',
        quantity: 1,
        shortage_policy: 'block',
      }),
    ]);
  });

  it('refuses to deduct raw materials on ship or on save', () => {
    expect(
      validateDeductionRule({
        order_type: NESTIEE_ORDER_TYPE,
        trigger: 'on_ship',
        material_kind: 'raw',
        material_key: '冰糖',
        qty_basis: 'per_bottle',
        quantity: 1,
        shortage_policy: 'block',
      }),
    ).toMatch(/stew/i);
  });

  it('deducts remaining gift boxes once and lets a specific rule replace the wildcard', () => {
    const rules = [
      rule({ id: 1, order_type: NESTIEE_ORDER_TYPE, material_kind: 'gift_box', qty_basis: 'per_box', shortage_policy: 'allow_negative' }),
      rule({
        id: 2,
        order_type: NESTIEE_ORDER_TYPE,
        material_kind: 'gift_box',
        material_key: 'star',
        qty_basis: 'per_box',
        quantity: 2,
        shortage_policy: 'allow_negative',
      }),
    ];
    const first = planShipDeductions({
      rules,
      giftNeeds: [
        { needKey: 'gift:star', remaining: 3, label: 'Star' },
        { needKey: 'gift:moon', remaining: 1, label: 'Moon' },
      ],
      bottleNeeds: [],
    });
    expect(first.find((line) => line.materialKey === 'star')).toMatchObject({ stockQty: 6, fulfillQty: 3 });
    expect(first.find((line) => line.materialKey === 'moon')).toMatchObject({ stockQty: 1, fulfillQty: 1 });
    const again = planShipDeductions({
      rules,
      giftNeeds: [
        { needKey: 'gift:star', remaining: 0, label: 'Star' },
        { needKey: 'gift:moon', remaining: 0, label: 'Moon' },
      ],
      bottleNeeds: [],
    });
    expect(again).toEqual([]);
  });

  it('blocks 回禮 bottles and does not treat an on-ship rule as a stew deduction', () => {
    const rules = [
      rule({
        id: 3,
        order_type: WEDDING_GIFT_ORDER_TYPE,
        material_kind: 'finished',
        qty_basis: 'per_bottle',
        shortage_policy: 'block',
      }),
    ];
    const ship = planShipDeductions({
      rules,
      giftNeeds: [],
      bottleNeeds: [{ needKey: 'bottle:45g|rock_sugar', remaining: 4, label: '45g' }],
    });
    expect(ship).toEqual([
      expect.objectContaining({ stockQty: 4, shortagePolicy: 'block', kind: 'finished' }),
    ]);
    expect(planStewDeductions({ rules, stewBottles: 4, stewGiftBoxes: 0 })).toEqual([]);
  });
});

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const RULE_USER = 99981;

describe.skipIf(!hasDb)('deduction rule storage', () => {
  it('seeds once, lets an edit stick, and does not reseed after delete', async () => {
    const db = (await import('./db')).default;
    const { ensureKitchenDeductionRules, listDeductionRules, deleteDeductionRule, updateDeductionRule } = await import(
      './deduction-rules-server'
    );
    await db.prepare('DELETE FROM kitchen_deduction_rules WHERE user_id = ?').run(RULE_USER);
    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run(`kitchen_deduction_rules_seed_v1:${RULE_USER}`);
    await db.prepare('DELETE FROM users WHERE id = ?').run(RULE_USER);
    await db.prepare('INSERT INTO users (id, email, password_hash, name) VALUES (?, ?, ?, ?)').run(
      RULE_USER,
      'rules@example.com',
      'hash',
      'Rules',
    );

    await ensureKitchenDeductionRules(RULE_USER);
    await ensureKitchenDeductionRules(RULE_USER);
    const seeded = await listDeductionRules(RULE_USER);
    expect(seeded).toHaveLength(2);
    const nestiee = seeded.find((rule) => rule.order_type === NESTIEE_ORDER_TYPE);
    expect(nestiee?.shortage_policy).toBe('allow_negative');
    const updated = await updateDeductionRule(RULE_USER, nestiee!.id, {
      ...nestiee!,
      quantity: 2,
    });
    expect(updated?.quantity).toBe(2);

    for (const rule of await listDeductionRules(RULE_USER)) {
      await deleteDeductionRule(RULE_USER, rule.id);
    }
    await ensureKitchenDeductionRules(RULE_USER);
    expect(await listDeductionRules(RULE_USER)).toEqual([]);

    await db.prepare('DELETE FROM kitchen_deduction_rules WHERE user_id = ?').run(RULE_USER);
    await db.prepare('DELETE FROM app_migrations WHERE key = ?').run(`kitchen_deduction_rules_seed_v1:${RULE_USER}`);
    await db.prepare('DELETE FROM users WHERE id = ?').run(RULE_USER);
  });
});
