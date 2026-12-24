import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import {
  adjustStock,
  productInventoryFromKitchenState,
  resolveKitchenOwnerUserId,
} from '@/lib/kitchen-server';

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (session.role !== 'admin') {
    return NextResponse.json({ error: 'Only admin can adjust stock' }, { status: 403 });
  }

  const ownerId = await resolveKitchenOwnerUserId();
  try {
    const body = await request.json();
    const key = String(body.key || body.boxId || '');
    const quantity = Number(body.quantity);
    const result = await adjustStock(ownerId, session.userId, true, {
      kind: 'shipping_box',
      key,
      quantity,
    });
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({
      state: result.state ? productInventoryFromKitchenState(result.state) : undefined,
    });
  } catch {
    return NextResponse.json({ error: 'Failed to adjust stock' }, { status: 500 });
  }
}
