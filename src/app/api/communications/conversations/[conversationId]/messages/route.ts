import { NextResponse, type NextRequest } from 'next/server';
import { getPermittedUser } from '@/lib/auth/session';
import { toActionResult } from '@/lib/errors';
import { conversationContext, conversationMessages, conversationSendState } from '@/features/communications/server';

/**
 * Focused-chat polling endpoint (GET, incremental).
 *
 * The open chat calls this every ~5 seconds with `since` set to the last
 * change cursor it saw — the response contains ONLY messages created or
 * changed after that cursor, plus a refreshed send state, so the client never
 * downloads the whole conversation on each poll. Authorization is enforced
 * server-side per request (store scope resolved from the conversation).
 */

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest, context: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await context.params;
  try {
    const user = await getPermittedUser();
    const since = request.nextUrl.searchParams.get('since');
    const before = request.nextUrl.searchParams.get('before');
    const [payload, ctx, sendState] = await Promise.all([
      conversationMessages(user, conversationId, { since, before }),
      since ? Promise.resolve(null) : conversationContext(user, conversationId),
      conversationSendState(user, conversationId).catch(() => null),
    ]);
    return NextResponse.json({
      ok: true,
      messages: payload.messages,
      serverTime: payload.serverTime,
      hasOlderLocally: payload.hasOlderLocally,
      context: ctx,
      sendState,
    });
  } catch (error) {
    const result = toActionResult(error);
    return NextResponse.json(result, { status: result.ok ? 200 : 403 });
  }
}
