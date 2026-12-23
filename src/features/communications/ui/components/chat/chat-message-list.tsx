'use client';

import * as React from 'react';
import { AlertTriangle, Check, CheckCheck, Clock3, Paperclip, WifiOff } from 'lucide-react';
import type { ChatMessageView } from '../../../shared';
import { MESSAGE_STATUS_LABELS } from '../../../shared';
import { formatDateTime } from '@/lib/dates';

/**
 * The scrollable message history of one conversation.
 *
 * Compact bubbles (customer left, Page/staff right), timestamps, sender names,
 * attachment indicators where the platform only exposes metadata, and clear
 * delivery state for outgoing messages: sending clock → sent check → delivered
 * double check → read (blue) → failed with the understandable reason inline.
 * No dense table, no horizontal scrolling.
 */

function StatusIcon({ message }: { message: ChatMessageView }) {
  if (message.direction !== 'OUTBOUND') return null;
  switch (message.status) {
    case 'PENDING':
    case 'SENDING':
      return <Clock3 className="size-3" aria-label={MESSAGE_STATUS_LABELS[message.status]} />;
    case 'SENT':
      return <Check className="size-3" aria-label="Sent" />;
    case 'DELIVERED':
      return <CheckCheck className="size-3" aria-label="Delivered" />;
    case 'READ':
      return <CheckCheck className="size-3 text-blue-500" aria-label="Read" />;
    case 'FAILED':
      return <AlertTriangle className="size-3 text-destructive" aria-label="Failed" />;
    default:
      return null;
  }
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function ChatMessageList({
  messages,
  hasOlderLocally,
  loadingOlder,
  onLoadOlder,
  platform,
  syncing,
}: {
  messages: ChatMessageView[];
  hasOlderLocally: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  syncing: boolean;
}) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const bottomAnchorRef = React.useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = React.useRef(true);
  const lastMessageKeyRef = React.useRef<string | null>(null);

  // Auto-scroll to the newest message unless the user scrolled up to read.
  React.useEffect(() => {
    const last = messages[messages.length - 1];
    const key = last ? `${last.id}:${last.status}` : null;
    if (key !== lastMessageKeyRef.current && stickToBottomRef.current) {
      bottomAnchorRef.current?.scrollIntoView({ block: 'end' });
    }
    lastMessageKeyRef.current = key;
  }, [messages]);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottomRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80;
  };

  if (messages.length === 0) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center text-sm text-muted-foreground" data-chat-empty>
        <p>No messages to display yet.</p>
        {platform === 'WHATSAPP' ? (
          <p className="max-w-xs text-xs">
            The WhatsApp Cloud API does not provide older chat history — messages appear here from the moment this number was connected.
          </p>
        ) : (
          <p className="max-w-xs text-xs">
            New messages arrive here through the webhook. Use “Sync history” to pull recent history from Meta — Meta may not expose the complete conversation.
          </p>
        )}
      </div>
    );
  }

  let lastDay = '';
  return (
    <div
      ref={scrollRef}
      onScroll={onScroll}
      className="flex-1 space-y-1.5 overflow-y-auto overscroll-contain px-3 py-3"
      data-chat-message-list
    >
      {hasOlderLocally ? (
        <div className="flex justify-center pb-1">
          <button
            type="button"
            onClick={onLoadOlder}
            disabled={loadingOlder || syncing}
            className="rounded-full border bg-background px-3 py-1 text-xs font-medium text-muted-foreground hover:bg-muted disabled:opacity-50"
          >
            {loadingOlder ? 'Loading…' : 'Load older messages'}
          </button>
        </div>
      ) : null}
      {messages.map((message) => {
        const day = dayLabel(message.sentAt);
        const showDay = day !== lastDay;
        lastDay = day;
        const outbound = message.direction === 'OUTBOUND';
        return (
          <React.Fragment key={message.id}>
            {showDay ? (
              <p className="py-1 text-center text-[11px] font-medium text-muted-foreground">{day}</p>
            ) : null}
            <div className={`flex ${outbound ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[85%] rounded-2xl px-3 py-2 text-sm shadow-sm ${
                  outbound ? 'rounded-br-md bg-primary/10' : 'rounded-bl-md bg-muted/60'
                } ${message.status === 'FAILED' ? 'border border-destructive/40' : ''}`}
                data-chat-message={message.id}
                data-chat-message-direction={message.direction}
              >
                <p className="whitespace-pre-wrap break-words">
                  {message.text ?? <span className="italic text-muted-foreground">[{message.messageType}]</span>}
                </p>
                {message.attachments.length > 0 ? (
                  <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                    <Paperclip className="size-3" aria-hidden />
                    {message.attachments.map((attachment) => (
                      <span key={attachment.id} className="break-all">
                        {attachment.type}
                        {attachment.filename ? ` · ${attachment.filename}` : ''}
                      </span>
                    ))}
                  </p>
                ) : null}
                <p className="mt-1 flex items-center justify-end gap-1 text-[10px] uppercase tracking-wide text-muted-foreground">
                  <span>
                    {outbound ? (message.sentByName ? message.sentByName : 'Page') : 'Customer'} · {formatDateTime(message.sentAt)}
                  </span>
                  <StatusIcon message={message} />
                </p>
                {message.status === 'FAILED' && message.failureMessage ? (
                  <p className="mt-1 flex items-start gap-1 text-xs text-destructive">
                    <WifiOff className="mt-0.5 size-3 shrink-0" aria-hidden />
                    <span>{message.failureMessage}</span>
                  </p>
                ) : null}
              </div>
            </div>
          </React.Fragment>
        );
      })}
      <div ref={bottomAnchorRef} />
    </div>
  );
}
