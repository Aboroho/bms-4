'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import type { ChatMessageView, ChatSendState, ConversationContextView } from '../../../shared';
import { ChatPanel } from './chat-panel';
import { MobileChatShell } from './mobile-chat-shell';
import { ConversationContextPanel } from './conversation-context-panel';
import { useIsMobile } from '../../hooks/use-is-mobile';

/**
 * The contextual chat: ONE conversation, no global list, a clear back action
 * to the originating customer/order page.
 *
 * Desktop keeps the dashboard card with the context panel on the right and
 * exactly one header (the panel’s own, with a labelled back button). On
 * phones it becomes the same genuine full-screen surface as the inbox chat
 * (`MobileChatShell` over all dashboard chrome, composer above the
 * keyboard); customer/order details move into the header’s context sheet
 * instead of a permanent strip. It reuses the exact same ChatPanel, data
 * and send pipeline as the global inbox — contextual access never creates
 * duplicate conversation records.
 */
export function FocusedChat({
  context,
  initialMessages,
  initialHasOlderLocally,
  initialSendState,
  backHref,
  backLabel,
}: {
  context: ConversationContextView;
  initialMessages: ChatMessageView[];
  initialHasOlderLocally: boolean;
  initialSendState: ChatSendState;
  backHref: string;
  backLabel: string;
}) {
  const router = useRouter();
  const isMobile = useIsMobile();
  const goBack = React.useCallback(() => {
    router.push(backHref);
  }, [router, backHref]);

  const panel = (
    <ChatPanel
      context={context}
      initialMessages={initialMessages}
      initialHasOlderLocally={initialHasOlderLocally}
      initialSendState={initialSendState}
      onBack={goBack}
      backLabel={backLabel}
      backLabelVisible
      showContextButton={isMobile}
    />
  );

  if (isMobile) {
    return (
      <div data-focused-chat={context.id}>
        <MobileChatShell>{panel}</MobileChatShell>
      </div>
    );
  }

  return (
    <div className="flex h-[calc(100dvh-8.5rem)] min-h-[420px] flex-col overflow-hidden rounded-lg border bg-card" data-focused-chat={context.id}>
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 flex-1">{panel}</div>
        <div className="hidden w-[260px] shrink-0 overflow-y-auto border-l p-3 lg:block">
          <ConversationContextPanel context={context} compact />
        </div>
      </div>
    </div>
  );
}
