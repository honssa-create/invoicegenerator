import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import {
  adjustStock,
  productInventoryFromKitchenState,
  resolveKitchenOwnerUserId,
  setInventoryProductQuantity,
} from '@/lib/kitchen-server';
import { sessionCanWriteSection } from '@/lib/permissions';

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const canWrite = sessionCanWriteSection(
    session.role,
    session.permissions,
    'stocks',
    session.readOnlySections,
  );
  if (!canWrite) {
    return NextResponse.json({ error: 'No permission to adjust stock' }, { status: 403 });
  }

  const ownerId = await resolveKitchenOwnerUserId();
  try {
    const body = await request.json();
    const quantity = Number(body.quantity);
    const productId = Number(body.productId ?? body.id);
    const result =
      Number.isFinite(productId) && productId > 0
        ? await setInventoryProductQuantity(ownerId, session.userId, true, {
            id: productId,
            quantity,
            needed: body.needed,
          })
        : await adjustStock(ownerId, session.userId, true, {
            kind: 'shipping_box',
            key: String(body.key || body.boxId || ''),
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
