import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { getDataOwnerId } from '@/lib/org-server';
import { loadWooShipDashboard } from '@/lib/ship-dashboards-server';
import { resolveNestieeWooShipUserId } from '@/lib/woo-ship-sync';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const ownerId = await resolveNestieeWooShipUserId(await getDataOwnerId(session));
  const page = await loadWooShipDashboard(ownerId);
  return NextResponse.json({ page }, { headers: { 'Cache-Control': 'no-store' } });
}
