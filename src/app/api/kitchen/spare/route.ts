import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { recordSpareTaken, resolveKitchenOwnerUserId } from '@/lib/kitchen-server';

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const ownerId = await resolveKitchenOwnerUserId();

  try {
    const body = await request.json();
    const result = await recordSpareTaken(
      ownerId,
      session.userId,
      { lines: body.lines, orderNumber: body.orderNumber },
      { isAdmin: session.role === 'admin' },
    );
    if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
    return NextResponse.json({ state: result.state });
  } catch {
    return NextResponse.json({ error: 'Failed to record spare quantity' }, { status: 500 });
  }
}
