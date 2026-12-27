'use client';

import * as React from 'react';
import { ArrowDown } from 'lucide-react';
import type { ChatMessageView } from '../../../shared';
import { ChatMessageBubble } from './chat-message-bubble';

/**
 * The chat’s own scroll container — the dashboard page never scrolls while a
 * conversation is open.
 *
 * Scroll rules:
 *  - opens pinned to the LATEST message;
 *  - auto-scrolls on new messages ONLY while the reader is at the bottom;
 *    reading older history is never interrupted (a “jump to latest” button
 *    appears instead);
 *  - loading older messages preserves the reading position (scroll anchoring
 *    by height delta);
 *  - keyboard open/close resizes the visual viewport: when sticking, the
 *    latest message stays visible; otherwise the scroll position is kept.
 * Only the container scrolls — no page-level scrollIntoView anywhere.
 */

function dayLabel(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function senderLabelOf(message: ChatMessageView): string {
  return message.direction === 'OUTBOUND' ? (message.sentByName ?? 'Page') : 'Customer';
}

const STICK_THRESHOLD_PX = 80;

export function ChatMessageList({
  messages,
  hasOlderLocally,
  loadingOlder,
  onLoadOlder,
  onRetry,
  onReply,
  platform,
  syncing,
}: {
  messages: ChatMessageView[];
  hasOlderLocally: boolean;
  loadingOlder: boolean;
  onLoadOlder: () => void;
  onRetry?: (message: ChatMessageView) => void;
  /** Starts a quoted reply to a message (composer shows the preview). */
  onReply?: (message: ChatMessageView) => void;
  platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
  syncing: boolean;
}) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const stickToBottomRef = React.useRef(true);
  const olderAnchorRef = React.useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const [showJumpToLatest, setShowJumpToLatest] = React.useState(false);

  const scrollToLatest = React.useCallback((behavior: ScrollBehavior = 'auto') => {
    const element = scrollRef.current;
    if (!element) return;
    if (behavior === 'auto') {
      element.scrollTop = element.scrollHeight;
    } else {
      element.scrollTo({ top: element.scrollHeight, behavior });
    }
    stickToBottomRef.current = true;
    setShowJumpToLatest(false);
  }, []);

  // After render: honour older-load anchoring, else stick to latest if asked.
  React.useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const anchor = olderAnchorRef.current;
    if (anchor) {
      olderAnchorRef.current = null;
      element.scrollTop = anchor.scrollTop + Math.max(0, element.scrollHeight - anchor.scrollHeight);
      return;
    }
    if (stickToBottomRef.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages]);

  // Keyboard/viewport resizes: keep the latest visible only when sticking.
  React.useEffect(() => {
    const element = scrollRef.current;
    if (!element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (stickToBottomRef.current) {
        element.scrollTop = element.scrollHeight;
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_THRESHOLD_PX;
    stickToBottomRef.current = atBottom;
    setShowJumpToLatest(!atBottom && messages.length > 0);
  };

  const handleLoadOlder = () => {
    const element = scrollRef.current;
    if (element) {
      olderAnchorRef.current = { scrollHeight: element.scrollHeight, scrollTop: element.scrollTop };
    }
    onLoadOlder();
  };

  const jumpToLatest = () => {
    const reduceMotion = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    scrollToLatest(reduceMotion ? 'auto' : 'smooth');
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
  let lastSender = '';
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 space-y-1 overflow-y-auto overscroll-contain px-2.5 py-3 [overflow-anchor:auto] sm:px-3"
        data-chat-message-list
      >
        {hasOlderLocally ? (
          <div className="flex justify-center pb-1">
            <button
              type="button"
              onClick={handleLoadOlder}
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
          const sender = senderLabelOf(message);
          const showSender = sender !== lastSender;
          lastSender = sender;
          return (
            <React.Fragment key={message.id}>
              {showDay ? (
                <p className="py-1 text-center text-[11px] font-medium text-muted-foreground" data-chat-day>{day}</p>
              ) : null}
              <ChatMessageBubble message={message} showSender={showSender} onRetry={onRetry} onReply={onReply} />
            </React.Fragment>
          );
        })}
      </div>
      {showJumpToLatest ? (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-3 left-1/2 inline-flex -translate-x-1/2 items-center gap-1 rounded-full bg-foreground px-3 py-1.5 text-xs font-medium text-background shadow-md"
          data-chat-jump-latest
        >
          <ArrowDown className="size-3.5" aria-hidden /> Latest messages
        </button>
      ) : null}
    </div>
  );
}
