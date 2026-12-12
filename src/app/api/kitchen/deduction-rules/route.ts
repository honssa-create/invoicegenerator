import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { resolveKitchenOwnerUserId } from '@/lib/kitchen-server';
import {
  createDeductionRule,
  listDeductionRules,
} from '@/lib/deduction-rules-server';
import type { DeductionRuleInput } from '@/lib/deduction-rules';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const ownerId = await resolveKitchenOwnerUserId();
  const rules = await listDeductionRules(ownerId);
  return NextResponse.json({ rules });
}

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.role !== 'admin') {
    return NextResponse.json({ error: 'Only admin can edit deduction rules' }, { status: 403 });
  }
  const ownerId = await resolveKitchenOwnerUserId();
  try {
    const body = (await request.json()) as DeductionRuleInput;
    const rule = await createDeductionRule(ownerId, body);
    return NextResponse.json({ rule });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to save rule';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
