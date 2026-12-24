import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import {
  loadDefectiveBottlesByScheduleProduct,
  recordDefectiveBottles,
  resolveKitchenOwnerUserId,
} from '@/lib/kitchen-server';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const ownerId = await resolveKitchenOwnerUserId();
  try {
    const defectiveByProduct = await loadDefectiveBottlesByScheduleProduct(ownerId);
    return NextResponse.json({ defectiveByProduct });
  } catch {
    return NextResponse.json({ error: 'Failed to load defective bottles' }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const ownerId = await resolveKitchenOwnerUserId();

  try {
    const body = await request.json();
    const result = await recordDefectiveBottles(
      ownerId,
      session.userId,
      { lines: body.lines },
      { isAdmin: session.role === 'admin' },
    );
    if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
    const defectiveByProduct = await loadDefectiveBottlesByScheduleProduct(ownerId);
    return NextResponse.json({ state: result.state, defectiveByProduct });
  } catch {
    return NextResponse.json({ error: 'Failed to record defective bottles' }, { status: 500 });
  }
}
