import db from './db';
import {
  SEEDED_DEDUCTION_RULES,
  validateDeductionRule,
  type DeductionRule,
  type DeductionRuleInput,
} from './deduction-rules';

type RuleRow = {
  id: number;
  order_type: string;
  trigger: DeductionRule['trigger'];
  material_kind: DeductionRule['material_kind'];
  material_key: string;
  qty_basis: DeductionRule['qty_basis'];
  quantity: number;
  shortage_policy: DeductionRule['shortage_policy'];
  active: number;
};

function seedKey(userId: number): string {
  return `kitchen_deduction_rules_seed_v1:${userId}`;
}

function toRule(row: RuleRow): DeductionRule {
  return {
    id: Number(row.id),
    order_type: row.order_type,
    trigger: row.trigger,
    material_kind: row.material_kind,
    material_key: row.material_key || '*',
    qty_basis: row.qty_basis,
    quantity: Number(row.quantity) || 0,
    shortage_policy: row.shortage_policy,
    active: Number(row.active) !== 0,
  };
}

async function readDeductionRules(userId: number): Promise<DeductionRule[]> {
  const rows = (await db
    .prepare(
      `SELECT id, order_type, trigger, material_kind, material_key, qty_basis, quantity, shortage_policy, active
       FROM kitchen_deduction_rules
       WHERE user_id = ?
       ORDER BY id ASC`,
    )
    .all(userId)) as RuleRow[];
  return rows.map(toRule);
}

export async function listDeductionRules(userId: number): Promise<DeductionRule[]> {
  await ensureKitchenDeductionRules(userId);
  return readDeductionRules(userId);
}

/**
 * Insert the two existing ship rules once per kitchen owner.
 * Deleting them later does not bring them back, and nothing walks old orders.
 */
export async function ensureKitchenDeductionRules(userId: number): Promise<void> {
  const key = seedKey(userId);
  const existing = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(key);
  if (!existing) {
    await db.transaction(async () => {
      const again = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(key);
      if (again) return;
      for (const rule of SEEDED_DEDUCTION_RULES) {
        await insertRule(userId, rule);
      }
      await db.prepare('INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING').run(key);
    });
  }
  await disableWeddingFinishedShipRulesOnce(userId);
}

/** Wedding ship must not deduct 成品樽. Deactivate the old seeded rule once. */
async function disableWeddingFinishedShipRulesOnce(userId: number): Promise<void> {
  const key = `kitchen_wedding_ship_finished_off_v1:${userId}`;
  const done = await db.prepare('SELECT key FROM app_migrations WHERE key = ?').get(key);
  if (done) return;
  await db
    .prepare(
      `UPDATE kitchen_deduction_rules
       SET active = 0, updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
       WHERE user_id = ? AND order_type = ? AND trigger = 'on_ship' AND material_kind = 'finished'`,
    )
    .run(userId, '燕窩回禮燉製');
  await db.prepare('INSERT INTO app_migrations (key) VALUES (?) ON CONFLICT DO NOTHING').run(key);
}

async function insertRule(userId: number, input: DeductionRuleInput): Promise<DeductionRule> {
  const error = validateDeductionRule(input);
  if (error) throw new Error(error);
  const key = (input.material_key ?? '*').trim() || '*';
  const result = await db
    .prepare(
      `INSERT INTO kitchen_deduction_rules (
         user_id, order_type, trigger, material_kind, material_key, qty_basis, quantity, shortage_policy, active
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      userId,
      input.order_type.trim(),
      input.trigger,
      input.material_kind,
      key,
      input.qty_basis,
      Number(input.quantity),
      input.shortage_policy,
      input.active === false ? 0 : 1,
    );
  const id = Number(result.lastInsertRowid);
  const rows = await readDeductionRules(userId);
  const created = rows.find((rule) => rule.id === id);
  if (!created) throw new Error('Failed to save deduction rule');
  return created;
}

export async function createDeductionRule(userId: number, input: DeductionRuleInput): Promise<DeductionRule> {
  await ensureKitchenDeductionRules(userId);
  return insertRule(userId, input);
}

export async function updateDeductionRule(
  userId: number,
  id: number,
  input: DeductionRuleInput,
): Promise<DeductionRule | null> {
  await ensureKitchenDeductionRules(userId);
  const error = validateDeductionRule(input);
  if (error) throw new Error(error);
  const key = (input.material_key ?? '*').trim() || '*';
  const result = await db
    .prepare(
      `UPDATE kitchen_deduction_rules SET
         order_type = ?,
         trigger = ?,
         material_kind = ?,
         material_key = ?,
         qty_basis = ?,
         quantity = ?,
         shortage_policy = ?,
         active = ?,
         updated_at = to_char(NOW() AT TIME ZONE 'Asia/Hong_Kong', 'YYYY-MM-DD HH24:MI:SS')
       WHERE id = ? AND user_id = ?`,
    )
    .run(
      input.order_type.trim(),
      input.trigger,
      input.material_kind,
      key,
      input.qty_basis,
      Number(input.quantity),
      input.shortage_policy,
      input.active === false ? 0 : 1,
      id,
      userId,
    );
  if (!result.changes) return null;
  const rows = await readDeductionRules(userId);
  return rows.find((rule) => rule.id === id) || null;
}

export async function deleteDeductionRule(userId: number, id: number): Promise<boolean> {
  await ensureKitchenDeductionRules(userId);
  const result = await db
    .prepare('DELETE FROM kitchen_deduction_rules WHERE id = ? AND user_id = ?')
    .run(id, userId);
  return result.changes > 0;
}
