import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import {
  createInventoryProduct,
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
    const result = await createInventoryProduct(ownerId, session.userId, true, body || {});
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({
      state: result.state ? productInventoryFromKitchenState(result.state) : undefined,
    });
  } catch {
    return NextResponse.json({ error: 'Failed to add product' }, { status: 500 });
  }
}
