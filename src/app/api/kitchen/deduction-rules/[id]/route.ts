import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { resolveKitchenOwnerUserId } from '@/lib/kitchen-server';
import { deleteDeductionRule, updateDeductionRule } from '@/lib/deduction-rules-server';
import type { DeductionRuleInput } from '@/lib/deduction-rules';

type RouteContext = { params: { id: string } };

export async function PATCH(request: Request, { params }: RouteContext) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.role !== 'admin') {
    return NextResponse.json({ error: 'Only admin can edit deduction rules' }, { status: 403 });
  }
  const id = Number(params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid rule' }, { status: 400 });
  }
  const ownerId = await resolveKitchenOwnerUserId();
  try {
    const body = (await request.json()) as DeductionRuleInput;
    const rule = await updateDeductionRule(ownerId, id, body);
    if (!rule) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
    return NextResponse.json({ rule });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed to update rule';
    return NextResponse.json({ error: message }, { status: 400 });
  }
}

export async function DELETE(request: Request, { params }: RouteContext) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.role !== 'admin') {
    return NextResponse.json({ error: 'Only admin can edit deduction rules' }, { status: 403 });
  }
  const id = Number(params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid rule' }, { status: 400 });
  }
  const ownerId = await resolveKitchenOwnerUserId();
  const removed = await deleteDeductionRule(ownerId, id);
  if (!removed) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
  return NextResponse.json({ ok: true });
}
