import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { getDataOwnerId } from '@/lib/org-server';
import { listRescheduleLog, loadOpsPage } from '@/lib/ops-updates-server';

export async function GET(request: Request) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });

  const ownerId = await getDataOwnerId(session);
  const month = new URL(request.url).searchParams.get('month');
  const [page, rescheduleLog] = await Promise.all([loadOpsPage(ownerId, month), listRescheduleLog(ownerId)]);
  return NextResponse.json({ page, rescheduleLog });
}
