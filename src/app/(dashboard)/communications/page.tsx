import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { requirePermission } from '@/lib/auth/authorize';
import { EmptyState } from '@/components/ui/empty-state';
import { MessageCircle } from 'lucide-react';
import { communicationStoreIdsFor } from '@/features/communications/server';
import {
  conversationContext,
  conversationMessages,
  conversationSendState,
  inboxConversations,
} from '@/features/communications/server';
import { InboxShell, type SelectedConversation } from '@/features/communications/ui/components/inbox/inbox-shell';

export const metadata: Metadata = { title: 'Conversations' };

/**
 * The global conversations inbox.
 *
 * Visible to staff holding `communications.history.view` in ANY assigned
 * store (aggregate read — the inbox itself spans stores, the active store
 * alone never decides). Every payload is permission-scoped server-side; a
 * `?c=<conversationId>` deep link preselects one conversation after the
 * server verifies the caller may view it.
 */
export default async function CommunicationsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('communications.history.view');
  const params = await searchParams;
  const selectedId = (Array.isArray(params.c) ? params.c[0] : params.c) ?? null;

  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  if (storeIds.length === 0) {
    return (
      <div className="space-y-5">
        <PageHeader title="Conversations" description="Unified Messenger, Instagram and WhatsApp conversations." breadcrumbs={[{ label: 'Conversations' }]} />
        <EmptyState
          icon={MessageCircle}
          title="No conversation access"
          description="You do not have conversation access in any store. Ask an administrator for the “View communication history” permission."
        />
      </div>
    );
  }

  const page = await inboxConversations(user, {});

  let initialSelected: SelectedConversation | null = null;
  if (selectedId) {
    try {
      const [context, messages, sendState] = await Promise.all([
        conversationContext(user, selectedId),
        conversationMessages(user, selectedId, {}),
        conversationSendState(user, selectedId).catch(() => null),
      ]);
      if (sendState) {
        initialSelected = {
          context,
          messages: messages.messages,
          hasOlderLocally: messages.hasOlderLocally,
          sendState,
        };
      }
    } catch {
      // Unknown or unauthorized deep link — the inbox renders without a selection.
      initialSelected = null;
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader
        title="Conversations"
        description="Messenger, Instagram and WhatsApp conversations across your permitted stores. Incoming messages arrive through the Meta webhook; the open chat refreshes every few seconds from the database."
        breadcrumbs={[{ label: 'Conversations' }]}
      />
      <InboxShell
        initialItems={page.items}
        initialStores={page.stores}
        initialAccounts={page.accounts}
        initialSelected={initialSelected}
      />
    </div>
  );
}
