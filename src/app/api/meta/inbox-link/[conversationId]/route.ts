import { NextResponse, type NextRequest } from 'next/server';
import { getPermittedUser } from '@/lib/auth/session';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { resolveConversationInboxLink, conversationInboxStore } from '@/features/communications/server';

/**
 * "Open in Meta Inbox" resolver for one conversation.
 *
 * Opened in a new tab from the communication history. Authorization is
 * enforced server-side: the user must hold `communications.history.view` in
 * the store that owns the conversation's connected account. The resolver then
 * produces the best available URL — resolving and caching the real
 * conversation/thread ID through the official Page Conversations API on the
 * first click — and redirects there. When nothing is resolvable it renders a
 * short, honest unavailable page instead of a broken link.
 */

export const dynamic = 'force-dynamic';

function unavailable(message: string, status: number): NextResponse {
  return new NextResponse(
    `<!doctype html><html><head><meta charset="utf-8"><title>Inbox link unavailable</title></head>` +
      `<body style="font-family:system-ui,sans-serif;padding:2rem;color:#333"><h1 style="font-size:1.1rem">Inbox link unavailable</h1><p>${message}</p></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8' } },
  );
}

export async function GET(_request: NextRequest, context: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await context.params;

  let user;
  try {
    user = await getPermittedUser();
  } catch {
    return unavailable('Sign in to open this conversation in Meta Business Suite.', 401);
  }

  const conversation = await conversationInboxStore(conversationId);
  if (!conversation) return unavailable('This conversation no longer exists.', 404);

  try {
    requireResourceStorePermission(user, conversation.storeId, 'communications.history.view');
  } catch {
    return unavailable('You do not have permission to view conversations of this store.', 403);
  }

  try {
    const link = await resolveConversationInboxLink(conversation.id);
    if (!link) {
      return unavailable(
        'No Meta inbox link can be generated for this conversation. Set the account’s Meta Business ID on the Meta settings page and reconnect the account.',
        200,
      );
    }
    return NextResponse.redirect(link.url);
  } catch {
    return unavailable('The inbox link could not be resolved right now. Try again later.', 500);
  }
}
