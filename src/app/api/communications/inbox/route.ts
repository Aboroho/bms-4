import { NextResponse, type NextRequest } from 'next/server';
import { getPermittedUser } from '@/lib/auth/session';
import { toActionResult } from '@/lib/errors';
import { inboxConversations } from '@/features/communications/server';

/**
 * Global conversation list polling endpoint (GET).
 *
 * The inbox refreshes with this every ~30–60 seconds (and after relevant
 * actions) — it is a plain paginated DATABASE query, never a Meta API call.
 * Store scoping happens server-side from the caller's permissions.
 */

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const user = await getPermittedUser();
    const params = request.nextUrl.searchParams;
    const platform = params.get('platform');
    const page = await inboxConversations(user, {
      search: params.get('search'),
      storeId: params.get('storeId'),
      platform: platform === 'MESSENGER' || platform === 'INSTAGRAM' || platform === 'WHATSAPP' ? platform : null,
      accountId: params.get('accountId'),
      unreadOnly: params.get('unreadOnly') === '1',
      cursor: params.get('cursor'),
    });
    return NextResponse.json({ ok: true, ...page });
  } catch (error) {
    const result = toActionResult(error);
    return NextResponse.json(result, { status: result.ok ? 200 : 403 });
  }
}
