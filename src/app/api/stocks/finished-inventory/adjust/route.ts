import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import {
  adjustStock,
  getKitchenStockSnapshot,
  resolveKitchenOwnerUserId,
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
    const sku = String(body.sku || body.key || '');
    const bucket = body.bucket === 'wedding' ? 'wedding' : 'daily';
    const quantity = Number(body.quantity);
    const result = await adjustStock(ownerId, session.userId, true, {
      kind: bucket === 'wedding' ? 'wedding_finished' : 'finished',
      key: sku,
      quantity,
    });
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    const snapshot = await getKitchenStockSnapshot(ownerId);
    return NextResponse.json({ finished: snapshot.finished });
  } catch {
    return NextResponse.json({ error: 'Failed to adjust stock' }, { status: 500 });
  }
}
