import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { getKitchenStockSnapshot, resolveKitchenOwnerUserId } from '@/lib/kitchen-server';
import { sessionCanWriteSection } from '@/lib/permissions';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const ownerId = await resolveKitchenOwnerUserId();
    const snapshot = await getKitchenStockSnapshot(ownerId);
    return NextResponse.json({
      finished: snapshot.finished,
      canWrite: sessionCanWriteSection(
        session.role,
        session.permissions,
        'stocks',
        session.readOnlySections,
      ),
    });
  } catch {
    return NextResponse.json({ error: 'Failed to load finished bottle inventory' }, { status: 500 });
  }
}
