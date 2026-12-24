import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { resolveKitchenOwnerUserId, adjustStock } from '@/lib/kitchen-server';
import { sessionCanWriteSection } from '@/lib/permissions';

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const canWrite = sessionCanWriteSection(
    session.role,
    session.permissions,
    'kitchen',
    session.readOnlySections,
  );
  if (!canWrite) {
    return NextResponse.json({ error: 'No permission to adjust stock' }, { status: 403 });
  }

  const ownerId = await resolveKitchenOwnerUserId();
  try {
    const body = await request.json();
    const kind = body.kind as
      | 'raw'
      | 'finished'
      | 'wedding_finished'
      | 'gift_box'
      | 'shipping_box'
      | 'air_column_cap';
    const key = String(body.key || '');
    const quantity = Number(body.quantity);
    const result = await adjustStock(ownerId, session.userId, true, { kind, key, quantity });
    if (result.error) {
      return NextResponse.json({ error: result.error }, { status: 400 });
    }
    return NextResponse.json({ state: result.state });
  } catch {
    return NextResponse.json({ error: 'Failed to adjust stock' }, { status: 500 });
  }
}
