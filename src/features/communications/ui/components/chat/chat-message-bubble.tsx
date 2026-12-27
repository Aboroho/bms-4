'use client';

import * as React from 'react';
import { AlertTriangle, Check, CheckCheck, Clock3, Reply, RotateCcw, WifiOff } from 'lucide-react';
import type { ChatMessageView } from '../../../shared';
import { MESSAGE_STATUS_LABELS } from '../../../shared';
import { formatDateTime } from '@/lib/dates';
import { ChatAttachment } from './chat-attachment';

/**
 * One chat bubble: customer left, staff right, compact and rounded, media
 * rendered inside the bubble, small timestamp + delivery state, and a clear
 * failed treatment with inline retry. Text + media stay together in ONE
 * bubble (WhatsApp captions ride on the media message).
 */

export function MessageStatusIcon({ message }: { message: ChatMessageView }) {
  if (message.direction !== 'OUTBOUND') return null;
  switch (message.status) {
    case 'PENDING':
    case 'SENDING':
      return <Clock3 className="size-3 shrink-0" aria-label={MESSAGE_STATUS_LABELS[message.status]} />;
    case 'SENT':
      return <Check className="size-3 shrink-0" aria-label="Sent" />;
    case 'DELIVERED':
      return <CheckCheck className="size-3 shrink-0" aria-label="Delivered" />;
    case 'READ':
      return <CheckCheck className="size-3 shrink-0 text-sky-400" aria-label="Read" />;
    case 'FAILED':
      return <AlertTriangle className="size-3 shrink-0 text-destructive" aria-label="Failed" />;
    default:
      return null;
  }
}

export function ChatMessageBubble({
  message,
  showSender,
  onRetry,
  onReply,
}: {
  message: ChatMessageView;
  /** Sender label shown only when it adds information (sender changes). */
  showSender: boolean;
  onRetry?: (message: ChatMessageView) => void;
  /**
   * Starts a reply to this message. Only offered for messages carrying a real
   * provider id — optimistic/provisional rows cannot be quoted yet (the
   * server re-validates the same rule).
   */
  onReply?: (message: ChatMessageView) => void;
}) {
  const outbound = message.direction === 'OUTBOUND';
  const failed = message.status === 'FAILED';
  const senderLabel = outbound ? (message.sentByName ?? 'Page') : 'Customer';
  const timeLabel = formatDateTime(message.sentAt);
  const hasText = Boolean(message.text?.trim());
  const canReply = Boolean(
    onReply &&
      !message.id.startsWith('local:') &&
      message.externalMessageId &&
      !message.externalMessageId.startsWith('pending:'),
  );
  const replyButton = canReply ? (
    <button
      type="button"
      onClick={() => onReply!(message)}
      className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center self-center rounded-full text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 lg:opacity-0 lg:group-hover:opacity-100"
      aria-label={`Reply to ${senderLabel}'s message`}
      title="Reply"
      data-chat-reply-button={message.id}
    >
      <Reply className="size-4" aria-hidden />
    </button>
  ) : null;

  return (
    <div className={`group flex flex-col ${outbound ? 'items-end' : 'items-start'}`}>
      {showSender ? (
        <p className={`mb-0.5 px-1 text-[11px] font-medium text-muted-foreground ${outbound ? 'text-right' : ''}`} data-chat-sender>
          {senderLabel}
        </p>
      ) : null}
      <div className={`flex w-full max-w-full items-center gap-0.5 ${outbound ? 'flex-row-reverse' : ''}`}>
        {replyButton}
      <div
        className={`max-w-[85%] rounded-2xl px-2.5 py-2 text-sm shadow-sm sm:max-w-[75%] ${
          outbound ? 'rounded-br-md bg-primary text-primary-foreground' : 'rounded-bl-md bg-muted/70 text-foreground'
        } ${failed ? 'border border-destructive/50 bg-destructive/10 text-foreground dark:bg-destructive/15' : ''}`}
        data-chat-message={message.id}
        data-chat-message-direction={message.direction}
      >
        {message.reply ? (
          <div
            className={`mb-1.5 rounded-lg px-2 py-1.5 ${
              outbound && !failed ? 'bg-primary-foreground/15' : 'bg-background/60 dark:bg-muted/60'
            }`}
            data-chat-reply-quote
          >
            <p className="truncate text-[11px] font-semibold leading-tight">{message.reply.senderName}</p>
            <p className="mt-0.5 line-clamp-2 break-words text-[11px] leading-snug opacity-80">{message.reply.previewText}</p>
          </div>
        ) : null}
        {message.attachments.length > 0 ? (
          <div className="space-y-1.5">
            {message.attachments.map((attachment) => (
              <ChatAttachment key={attachment.id} attachment={attachment} />
            ))}
          </div>
        ) : null}
        {hasText ? (
          <p className={`whitespace-pre-wrap break-words ${message.attachments.length > 0 ? 'mt-1.5' : ''}`}>{message.text}</p>
        ) : !message.attachments.length ? (
          <p className="italic opacity-70">[{message.messageType}]</p>
        ) : null}
        <p
          className={`mt-1 flex items-center justify-end gap-1 text-[10px] leading-none ${
            outbound && !failed ? 'text-primary-foreground/70' : 'text-muted-foreground'
          }`}
        >
          <span>{timeLabel}</span>
          <MessageStatusIcon message={message} />
        </p>
        {failed && message.failureMessage ? (
          <p className="mt-1 flex items-start gap-1 text-xs text-destructive">
            <WifiOff className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span>{message.failureMessage}</span>
          </p>
        ) : null}
        {failed && onRetry ? (
          <button
            type="button"
            onClick={() => onRetry(message)}
            className="mt-1.5 inline-flex min-h-8 items-center gap-1 rounded-md bg-destructive px-2.5 py-1 text-xs font-medium text-white hover:bg-destructive/90"
            data-chat-retry={message.id}
          >
            <RotateCcw className="size-3.5" aria-hidden /> Retry
          </button>
        ) : null}
      </div>
      </div>
    </div>
  );
}
