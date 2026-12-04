import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { importHubPlatform } from '@/lib/hub-sync';
import { clickupConfigured } from '@/lib/integration-settings-server';
import { getDataOwnerId } from '@/lib/org-server';
import { isSectionReadOnly } from '@/lib/permissions';
import { wooStoreConfigured } from '@/lib/woocommerce';

/**
 * Pull nestiee Woo orders and ClickUp 回禮 tasks into InvoiceFlow.
 * Read-only toward nestiee.com.hk and ClickUp — the same Hub sync the cron already runs.
 */
export async function POST(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (isSectionReadOnly(session.role, 'orders', session.readOnlySections)) {
    return NextResponse.json({ error: 'Read only' }, { status: 403 });
  }

  const ownerId = await getDataOwnerId(session);
  const [nestieeConfigured, clickupOn] = await Promise.all([
    wooStoreConfigured('nestiee', ownerId),
    clickupConfigured(ownerId),
  ]);
  if (!nestieeConfigured && !clickupOn) {
    return NextResponse.json({
      ok: false,
      nestieeConfigured: false,
      clickupConfigured: false,
      note: 'Live sync is not configured. Add the nestiee WooCommerce keys or ClickUp token under Settings → Integrations. This page still shows orders already stored in InvoiceFlow.',
    });
  }

  try {
    const results = [];
    if (nestieeConfigured) results.push(await importHubPlatform(ownerId, 'nestiee'));
    if (clickupOn) results.push(await importHubPlatform(ownerId, 'clickup'));
    return NextResponse.json({
      ok: true,
      nestieeConfigured,
      clickupConfigured: clickupOn,
      results,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Sync failed';
    return NextResponse.json({ error: message }, { status: 502 });
  }
}
