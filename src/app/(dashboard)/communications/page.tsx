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
 * Bounded inbox area: the page itself never scrolls — the conversation list
 * and the open chat own their internal scroll regions. The height subtracts
 * the fixed dashboard chrome around <main> (Topbar h-16, main top padding,
 * the compact title row, the gap, and main's bottom padding incl. the
 * mobile bottom-nav clearance) so the total is exactly one viewport tall on
 * every breakpoint instead of relying on the inbox guessing at offsets.
 * Slight over-subtraction leaves a small gap rather than a page scrollbar.
 */
const PAGE_BOUND_CLASS =
  'flex h-[max(18rem,calc(100dvh-16.5rem-env(safe-area-inset-bottom,0px)))] min-h-0 flex-col gap-2 sm:h-[max(18rem,calc(100dvh-17rem-env(safe-area-inset-bottom,0px)))] md:h-[max(18rem,calc(100dvh-10.5rem))]';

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
      <div className={PAGE_BOUND_CLASS} data-communications-page>
        <PageHeader title="Conversations" className="shrink-0 border-b-0 pb-0 sm:pb-0" />
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <EmptyState
            icon={MessageCircle}
            title="No conversation access"
            description="You do not have conversation access in any store. Ask an administrator for the “View communication history” permission."
          />
        </div>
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
    <div className={PAGE_BOUND_CLASS} data-communications-page>
      <PageHeader title="Conversations" className="shrink-0 border-b-0 pb-0 sm:pb-0" />
      <div className="min-h-0 flex-1">
        <InboxShell
          initialItems={page.items}
          initialStores={page.stores}
          initialAccounts={page.accounts}
          initialSelected={initialSelected}
        />
      </div>
    </div>
  );
}
