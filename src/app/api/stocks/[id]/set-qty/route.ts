import { NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/auth';
import { resolveDataOwnerId } from '@/lib/org-server';
import { sessionCanWriteSection } from '@/lib/permissions';
import { setStockItemQty } from '@/lib/stocks-server';

export async function POST(
  request: Request,
  { params }: { params: { id: string } }
) {
  const session = await getSessionFromRequest(request);
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  if (
    !sessionCanWriteSection(
      session.role,
      session.permissions,
      'stocks',
      session.readOnlySections,
    )
  ) {
    return NextResponse.json({ error: 'No permission to set stock quantity' }, { status: 403 });
  }

  const id = Number(params.id);
  if (!Number.isFinite(id) || id <= 0) {
    return NextResponse.json({ error: 'Invalid id' }, { status: 400 });
  }

  try {
    const body = await request.json();
    const ownerId = await resolveDataOwnerId(session);
    const result = await setStockItemQty(ownerId, id, Number(body.qty ?? body.quantity));
    if (result.error) {
      const status = result.error === 'Item not found' ? 404 : 400;
      return NextResponse.json({ error: result.error }, { status });
    }
    return NextResponse.json({ item: result.item });
  } catch {
    return NextResponse.json({ error: 'Failed to set stock quantity' }, { status: 500 });
  }
}
