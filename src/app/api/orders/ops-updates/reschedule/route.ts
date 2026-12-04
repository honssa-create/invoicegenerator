import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { getDataOwnerId } from '@/lib/org-server';
import { isSectionReadOnly } from '@/lib/permissions';
import { rescheduleWooTargetShip } from '@/lib/ops-updates-server';

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (isSectionReadOnly(session.role, 'orders', session.readOnlySections)) {
    return NextResponse.json({ error: 'Read only' }, { status: 403 });
  }

  const body = (await request.json().catch(() => null)) as { orderId?: unknown; targetShipDate?: unknown } | null;
  const orderId = Number(body?.orderId);
  const targetShipDate = String(body?.targetShipDate || '');
  if (!Number.isInteger(orderId) || orderId <= 0) {
    return NextResponse.json({ error: 'Order is required' }, { status: 400 });
  }

  const ownerId = await getDataOwnerId(session);
  const result = await rescheduleWooTargetShip(ownerId, orderId, targetShipDate);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, line: result.line, unchanged: result.unchanged });
}
