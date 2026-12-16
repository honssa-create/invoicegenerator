import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { denyReadOnlyWrite } from '@/lib/api-guard';
import { getDataOwnerId } from '@/lib/org-server';
import { resolveNestieeWooShipUserId, syncNestieeWooCommerce } from '@/lib/woo-ship-sync';

/**
 * Top-right button on /woo-ship.
 * Pulls Nestiee orders from the WooCommerce REST API, then the page reloads
 * `/api/orders/woo-ship`. Does not import ClickUp.
 */
export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const denied = denyReadOnlyWrite(session, 'orders', request.method);
  if (denied) return denied;

  const ownerId = await resolveNestieeWooShipUserId(await getDataOwnerId(session));
  try {
    const outcome = await syncNestieeWooCommerce(ownerId);
    if (!outcome.ok) {
      const status = outcome.result ? 502 : 400;
      return NextResponse.json({ error: outcome.error || 'Sync failed', ...outcome }, { status });
    }
    return NextResponse.json(outcome);
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sync failed';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
