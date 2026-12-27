import Link from 'next/link';
import { ExternalLink, Inbox, MessageCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { EmptyState } from '@/components/ui/empty-state';
import { formatDateTime } from '@/lib/dates';
import {
  PLATFORM_SHORT_LABELS,
  type CommunicationConversationView,
} from '@/features/communications/shared';
import { ChatAttachment } from './chat/chat-attachment';

/**
 * Compact, responsive communication history for customer and order pages.
 *
 * No dense table and no horizontal scrolling: each conversation is a light
 * card with its recent messages stacked vertically. "ordercode:" reference
 * messages are already filtered out server-side — they stay in storage for
 * traceability but are never presented as customer-facing messages. The Meta
 * inbox link opens in a new tab and is replaced by a clear unavailable note
 * when no link could be generated.
 */
export function CommunicationHistoryList({
  conversations,
  emptyDescription,
  openChatFrom,
}: {
  conversations: CommunicationConversationView[];
  emptyDescription: string;
  /**
   * Internal path of the page rendering this history (e.g. "/customers/…").
   * When provided, each conversation gets an "Open chat" link into the
   * focused in-app conversation — the selector staff use to pick the exact
   * conversation of a customer. The external Meta inbox link stays separate.
   */
  openChatFrom?: string;
}) {
  if (conversations.length === 0) {
    return <EmptyState icon={Inbox} title="No conversations captured" description={emptyDescription} />;
  }
  return (
    <ul className="space-y-3">
      {conversations.map((conversation) => (
        <li key={conversation.id} className="rounded-lg border bg-card p-3" data-communication-conversation={conversation.id}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                <Badge variant="secondary">{PLATFORM_SHORT_LABELS[conversation.platform]}</Badge>
                <span className="break-words">{conversation.accountDisplayName}</span>
                <span className="text-xs font-normal text-muted-foreground">({conversation.storeName})</span>
              </p>
              <p className="mt-0.5 break-words text-xs text-muted-foreground">
                {conversation.identityName ?? 'Unknown profile'}
                {conversation.identityUsername ? ` · @${conversation.identityUsername}` : ''} · <span className="font-mono">{conversation.externalUserId}</span>
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-3">
              {openChatFrom ? (
                <Link
                  href={`/communications/c/${conversation.id}?from=${encodeURIComponent(openChatFrom)}`}
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline"
                  data-open-chat={conversation.id}
                >
                  <MessageCircle className="size-3" aria-hidden /> Open chat
                </Link>
              ) : null}
              {conversation.inboxUrl ? (
                <a
                  href={conversation.inboxUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline"
                >
                  Open in Meta Inbox <ExternalLink className="size-3" aria-hidden />
                </a>
              ) : (
                <span className="text-xs text-muted-foreground" title="Set the account's Meta Business ID and reconnect to enable inbox links.">
                  Inbox link unavailable
                </span>
              )}
              {conversation.inboxBusinessIdMissing ? (
                <span className="text-xs text-warning" title="No Meta Business ID is set for this account, so this opens the asset inbox instead of the business inbox. Add one in Settings → Meta.">
                  Business ID not set
                </span>
              ) : null}
            </div>
          </div>
          {conversation.messages.length === 0 ? (
            <p className="mt-2 text-xs text-muted-foreground">No displayable messages yet.</p>
          ) : (
            <ol className="mt-2 space-y-1.5">
              {conversation.messages.map((message) => (
                <li
                  key={message.id}
                  className={`max-w-[85%] rounded-lg px-2.5 py-1.5 text-sm ${message.direction === 'INBOUND' ? 'bg-muted/60' : 'ml-auto bg-primary/10'}`}
                >
                  <p className="break-words whitespace-pre-wrap">
                    {message.text ?? <span className="text-muted-foreground italic">[{message.messageType}]</span>}
                  </p>
                  {message.attachments.length > 0 ? (
                    <div className="mt-1.5 space-y-1.5">
                      {message.attachments.map((attachment) => (
                        <ChatAttachment key={attachment.id} attachment={attachment} />
                      ))}
                    </div>
                  ) : null}
                  <p className="mt-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">
                    {message.direction === 'INBOUND' ? 'Customer' : 'Page'} · {formatDateTime(message.sentAt)}
                  </p>
                </li>
              ))}
            </ol>
          )}
        </li>
      ))}
    </ul>
  );
}
