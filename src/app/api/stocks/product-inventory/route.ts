import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { getProductInventoryTable, resolveKitchenOwnerUserId } from '@/lib/kitchen-server';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  try {
    const ownerId = await resolveKitchenOwnerUserId();
    const inventory = await getProductInventoryTable(ownerId);
    return NextResponse.json({
      ...inventory,
      isAdmin: session.role === 'admin',
    });
  } catch {
    return NextResponse.json({ error: 'Failed to load product inventory' }, { status: 500 });
  }
}
