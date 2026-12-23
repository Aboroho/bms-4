'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { ArrowLeft } from 'lucide-react';
import type { ChatMessageView, ChatSendState, ConversationContextView } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';
import { ChatPanel } from './chat-panel';
import { ConversationContextPanel } from './conversation-context-panel';

/**
 * The contextual chat: ONE conversation, no global list, a clear back action
 * to the originating customer/order page, and a compact context strip. On
 * phones it is a dedicated full-screen chat (dvh height, composer pinned,
 * messages independently scrollable). It reuses the exact same ChatPanel,
 * data and send pipeline as the global inbox — contextual access never
 * creates duplicate conversation records.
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
  return (
    <div className="flex h-[calc(100dvh-7.5rem)] min-h-[420px] flex-col overflow-hidden rounded-lg border bg-card lg:h-[calc(100dvh-8.5rem)]" data-focused-chat={context.id}>
      <div className="flex items-center gap-2 border-b px-2 py-1.5">
        <button
          type="button"
          onClick={() => router.push(backHref)}
          className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-2 text-sm font-medium hover:bg-muted"
          data-focused-chat-back
        >
          <ArrowLeft className="size-4" aria-hidden />
          <span className="truncate">{backLabel}</span>
        </button>
        <div className="min-w-0 flex-1 text-right">
          <p className="truncate text-sm font-semibold">{context.identityName ?? context.identityUsername ?? context.externalUserId}</p>
          <p className="truncate text-[11px] text-muted-foreground">
            {PLATFORM_SHORT_LABELS[context.platform]} · {context.accountDisplayName} · {context.storeName}
          </p>
        </div>
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="min-h-0 flex-1">
          <ChatPanel
            context={context}
            initialMessages={initialMessages}
            initialHasOlderLocally={initialHasOlderLocally}
            initialSendState={initialSendState}
            compact
          />
        </div>
        <div className="hidden w-[260px] shrink-0 overflow-y-auto border-l p-3 lg:block">
          <ConversationContextPanel context={context} compact />
        </div>
      </div>
      {/* Compact context strip on small screens — customer/order links stay reachable. */}
      <div className="border-t px-3 py-1.5 lg:hidden">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
          {context.customer ? (
            <button type="button" onClick={() => router.push(`/customers/${context.customer!.id}`)} className="font-medium text-primary underline-offset-2 hover:underline">
              {context.customer.name}
            </button>
          ) : (
            <span>Not linked to a customer</span>
          )}
          {context.order ? (
            <button type="button" onClick={() => router.push(`/orders/${context.order!.id}`)} className="font-medium text-primary underline-offset-2 hover:underline">
              Order {context.order.code}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  );
}
