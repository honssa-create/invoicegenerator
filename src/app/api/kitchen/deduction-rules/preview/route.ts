import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { previewOrderDeduction, resolveKitchenOwnerUserId } from '@/lib/kitchen-server';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const orderId = Number(new URL(request.url).searchParams.get('orderId'));
  if (!Number.isFinite(orderId) || orderId <= 0) {
    return NextResponse.json({ error: 'Enter an order id' }, { status: 400 });
  }
  const ownerId = await resolveKitchenOwnerUserId();
  const preview = await previewOrderDeduction(ownerId, orderId);
  if (!preview) return NextResponse.json({ error: 'Order not found' }, { status: 404 });
  return NextResponse.json({ preview });
}
