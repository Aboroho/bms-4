import type { Metadata } from 'next';
import { notFound } from 'next/navigation';

import { requirePermission } from '@/lib/auth/authorize';
import {
  conversationContext,
  conversationMessages,
  conversationSendState,
} from '@/features/communications/server';
import { FocusedChat } from '@/features/communications/ui/components/chat/focused-chat';

export const metadata: Metadata = { title: 'Conversation' };

/**
 * Contextual chat for ONE conversation, opened from a customer or order
 * detail page (or the history cards). It shows only the selected conversation —
 * never the global list — and a clear back action to the originating page.
 *
 * The `from` parameter must be an internal path (validated: starts with a
 * single "/") so the back action can never redirect off-site. The server
 * verifies the caller may view this exact conversation (store scope) —
 * contextual access never bypasses permissions and never creates duplicate
 * conversation records.
 */
export default async function FocusedConversationPage({
  params,
  searchParams,
}: {
  params: Promise<{ conversationId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requirePermission('communications.history.view');
  const { conversationId } = await params;
  const query = await searchParams;
  const rawFrom = (Array.isArray(query.from) ? query.from[0] : query.from) ?? '';
  const from = rawFrom.startsWith('/') && !rawFrom.startsWith('//') ? rawFrom : '/communications';
  const backLabel = from.startsWith('/customers/')
    ? 'Back to customer'
    : from.startsWith('/orders/')
      ? 'Back to order'
      : 'Back to conversations';

  let context, messages, sendState;
  try {
    [context, messages, sendState] = await Promise.all([
      conversationContext(user, conversationId),
      conversationMessages(user, conversationId, {}),
      conversationSendState(user, conversationId),
    ]);
  } catch {
    notFound();
  }

  return (
    <FocusedChat
      context={context!}
      initialMessages={messages!.messages}
      initialHasOlderLocally={messages!.hasOlderLocally}
      initialSendState={sendState!}
      backHref={from}
      backLabel={backLabel}
    />
  );
}
