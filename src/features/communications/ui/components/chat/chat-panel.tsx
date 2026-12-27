'use client';

import * as React from 'react';
import { AlertTriangle, History, RefreshCcw, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import type { ChatMessageView, ChatSendState, ConversationContextView } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';
import { retryConversationMessageAction, sendConversationMessageAction, syncConversationHistoryAction } from '../../../server/actions';
import { useConversationPolling } from '../../hooks/use-conversation-polling';
import { ChatMessageList } from './chat-message-list';
import { ChatComposer, type ComposerSubmit } from './chat-composer';

/**
 * One open conversation: history, composer, live updates.
 *
 * The SAME component serves the global inbox and the contextual customer/order
 * chat — there is no second implementation. Live updates come from the
 * database-backed 5-second poll (never Meta APIs); sends go through the
 * server action with an idempotency request id, an optimistic "Sending…"
 * bubble and a clear failed state with retry. "orderid:" reference messages
 * never reach this component — they are excluded server-side.
 */

function mergeMessages(current: ChatMessageView[], incoming: ChatMessageView[]): ChatMessageView[] {
  if (incoming.length === 0) return current;
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => (a.sentAt === b.sentAt ? a.id.localeCompare(b.id) : a.sentAt.localeCompare(b.sentAt)));
}

export function ChatPanel({
  context,
  initialMessages,
  initialHasOlderLocally,
  initialSendState,
  compact = false,
  onActivity,
}: {
  context: ConversationContextView;
  initialMessages: ChatMessageView[];
  initialHasOlderLocally: boolean;
  initialSendState: ChatSendState;
  /** Contextual mode renders a tighter header (no room to waste). */
  compact?: boolean;
  /** Notifies the inbox so list previews/unread can refresh. */
  onActivity?: () => void;
}) {
  const [messages, setMessages] = React.useState<ChatMessageView[]>(initialMessages);
  const [sendState, setSendState] = React.useState<ChatSendState>(initialSendState);
  const [sending, setSending] = React.useState(false);
  const [syncing, setSyncing] = React.useState(false);
  const [loadingOlder, setLoadingOlder] = React.useState(false);
  const [hasOlderLocally, setHasOlderLocally] = React.useState(initialHasOlderLocally);
  const [pollError, setPollError] = React.useState(false);
  const [confirmRetry, setConfirmRetry] = React.useState<{ id: string; detail: string } | null>(null);
  const pendingRef = React.useRef(new Map<string, { optimisticId: string; submit: ComposerSubmit }>()); // requestId -> optimistic attempt
  const readMarkedAtRef = React.useRef(0);

  // Reset when the user switches conversations inside the inbox.
  React.useEffect(() => {
    setMessages(initialMessages);
    setSendState(initialSendState);
    setHasOlderLocally(initialHasOlderLocally);
    pendingRef.current.clear();
    readMarkedAtRef.current = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context.id]);

  const markRead = React.useCallback(() => {
    const now = Date.now();
    if (now - readMarkedAtRef.current < 4000) return; // throttle
    readMarkedAtRef.current = now;
    void fetch(`/api/communications/conversations/${context.id}/read`, { method: 'POST' }).then(() => onActivity?.()).catch(() => undefined);
  }, [context.id, onActivity]);

  React.useEffect(() => {
    markRead();
  }, [markRead]);

  const handlePoll = React.useCallback(
    (result: { messages: ChatMessageView[]; serverTime: string }) => {
      setPollError(false);
      if (result.messages.length > 0) {
        setMessages((current) => mergeMessages(current, result.messages));
        if (result.messages.some((message) => message.direction === 'INBOUND')) markRead();
      }
    },
    [markRead],
  );

  const { refresh } = useConversationPolling({
    conversationId: context.id,
    enabled: true,
    onUpdate: handlePoll,
    onError: () => setPollError(true),
  });

  // The poll response carries a fresh send state via the context route only on
  // full loads; refresh the state opportunistically after sends/syncs.
  const refreshSendState = React.useCallback(async () => {
    try {
      const response = await fetch(`/api/communications/conversations/${context.id}/messages?since=${encodeURIComponent(new Date().toISOString())}`, { cache: 'no-store' });
      if (!response.ok) return;
      const body = (await response.json()) as { sendState?: ChatSendState };
      if (body.sendState) setSendState(body.sendState);
    } catch {
      // best-effort
    }
  }, [context.id]);

  const handleSend = ReactCallbackFix(async (submit: ComposerSubmit) => {
    setSending(true);
    const optimisticId = `local:${submit.requestId}`;
    pendingRef.current.set(submit.requestId, { optimisticId, submit });
    const optimistic: ChatMessageView = {
      id: optimisticId,
      direction: 'OUTBOUND',
      status: 'SENDING',
      messageType: submit.template ? 'template' : 'text',
      text: submit.text ?? `[template: ${submit.template!.name}]`,
      sentAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sentByName: 'You',
      failureMessage: null,
      failureCode: null,
      templateName: submit.template?.name ?? null,
      templateLanguageCode: submit.template?.language ?? null,
      attachments: [],
    };
    setMessages((current) => mergeMessages(current, [optimistic]));
    try {
      const result = await sendConversationMessageAction({
        conversationId: context.id,
        requestId: submit.requestId,
        text: submit.text,
        template: submit.template,
      });
      if (result.ok) {
        const sent = result.data;
        // Drop the optimistic bubble — the real row arrives via the refresh poll.
        setMessages((current) => current.filter((message) => message.id !== optimisticId));
        pendingRef.current.delete(submit.requestId);
        if (sent.status === 'FAILED') {
          // Adopt the SERVER row id so Retry goes through the server-side
          // retry command (definitive-failure new attempt / ambiguous
          // reconciliation), never a blind client resend.
          setMessages((current) =>
            mergeMessages(current, [
              {
                ...optimistic,
                id: sent.id,
                status: 'FAILED',
                externalMessageId: sent.externalMessageId ?? null,
                failureMessage: sent.failureMessage ?? 'The message could not be sent.',
                failureCode: sent.failureCode ?? null,
              },
            ]),
          );
          toast.error(
            sent.failureCode === 'OUTCOME_UNKNOWN'
              ? 'Meta could not confirm whether this message was delivered — use Retry, which checks first.'
              : (sent.failureMessage ?? 'The message could not be sent.'),
          );
        } else {
          refresh();
          onActivity?.();
        }
      } else {
        setMessages((current) =>
          mergeMessages(current, [
            { ...optimistic, status: 'FAILED', failureMessage: result.error ?? 'The message could not be sent.' },
          ]),
        );
        toast.error(result.error ?? 'The message could not be sent.');
      }
    } catch {
      setMessages((current) =>
        mergeMessages(current, [{ ...optimistic, status: 'FAILED', failureMessage: 'Network problem — the message was not confirmed. Retry to send it safely.' }]),
      );
      toast.error('Network problem — retry the send; it will not duplicate.');
    } finally {
      setSending(false);
      void refreshSendState();
    }
  });

  /**
   * Retries a persisted FAILED message through the server command: definitive
   * failures become a NEW linked attempt (same idempotency key is never reused
   * for a second send); ambiguous outcomes are reconciled against the echo
   * first and only resent after explicit staff confirmation.
   */
  const handleRetry = ReactCallbackFix(async (failed: ChatMessageView, attempt: { confirmAmbiguous?: boolean } = {}) => {
    if (failed.id.startsWith('local:')) {
      // The send never reached the server (transport error before a row
      // existed): resubmitting the same attempt is still idempotent.
      const pending = pendingRef.current.get(failed.id.slice('local:'.length));
      setMessages((current) => current.filter((message) => message.id !== failed.id));
      await handleSend(pending?.submit ?? { text: failed.text, template: failed.templateName ? { name: failed.templateName, language: failed.templateLanguageCode ?? 'en_US' } : null, requestId: failed.id.slice('local:'.length) });
      return;
    }
    setConfirmRetry(null);
    try {
      const result = await retryConversationMessageAction({ messageId: failed.id, confirmAmbiguous: attempt.confirmAmbiguous ?? false });
      if (!result.ok) {
        toast.error(result.error ?? 'The retry could not be started.');
        void refreshSendState();
        return;
      }
      if (result.data.needsConfirmation) {
        setConfirmRetry({ id: failed.id, detail: result.data.detail ?? 'This message may already have been delivered.' });
        return;
      }
      if (result.data.detail) toast.info(result.data.detail);
      // The new attempt (or adopted echo) is a different row — refresh from the server.
      refresh();
      onActivity?.();
      void refreshSendState();
    } catch {
      toast.error('Network problem — the retry was not confirmed. Refresh to check the message state.');
    }
  });

  const handleSync = ReactCallbackFix(async () => {
    setSyncing(true);
    try {
      const result = await syncConversationHistoryAction({ conversationId: context.id, older: false });
      if (result.ok) {
        toast.success(result.data.note);
        if (result.data.imported > 0) refresh();
      } else {
        toast.error(result.error ?? 'History sync failed.');
      }
    } finally {
      setSyncing(false);
    }
  });

  const handleLoadOlder = ReactCallbackFix(async () => {
    const oldest = messages[0];
    if (!oldest) return;
    setLoadingOlder(true);
    try {
      const response = await fetch(
        `/api/communications/conversations/${context.id}/messages?before=${encodeURIComponent(oldest.sentAt)}`,
        { cache: 'no-store' },
      );
      if (response.ok) {
        const body = (await response.json()) as { messages: ChatMessageView[]; hasOlderLocally: boolean };
        setMessages((current) => mergeMessages(current, body.messages ?? []));
        setHasOlderLocally(body.hasOlderLocally);
      }
    } finally {
      setLoadingOlder(false);
    }
  });

  return (
    <div className="flex h-full min-h-0 flex-col" data-chat-panel={context.id}>
      {!compact ? (
        <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">
              {context.identityName ?? context.identityUsername ?? context.externalUserId}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {PLATFORM_SHORT_LABELS[context.platform]} · {context.accountDisplayName} ({context.storeName})
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing || context.platform === 'WHATSAPP'}
              title={context.platform === 'WHATSAPP' ? 'The WhatsApp Cloud API provides no chat history' : 'Pull recent history from Meta'}
              className="inline-flex min-h-9 items-center gap-1 rounded-md border px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <History className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">{syncing ? 'Syncing…' : 'Sync history'}</span>
            </button>
            <button
              type="button"
              onClick={refresh}
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md border text-muted-foreground hover:bg-muted"
              aria-label="Refresh conversation"
            >
              <RefreshCcw className="size-3.5" aria-hidden />
            </button>
          </div>
        </div>
      ) : null}

      {!context.accountConnected ? (
        <p className="flex items-start gap-1.5 border-b bg-destructive/10 px-3 py-2 text-xs text-destructive" data-chat-disconnected>
          <Unplug className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>This conversation’s connected account is disconnected — history stays readable, but sending and syncing are disabled until it is reconnected on the Meta settings page.</span>
        </p>
      ) : null}
      {pollError ? (
        <p className="flex items-center gap-1.5 border-b bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="size-3" aria-hidden /> Live updates are retrying…
        </p>
      ) : null}

      <ChatMessageList
        messages={messages}
        hasOlderLocally={hasOlderLocally}
        loadingOlder={loadingOlder}
        onLoadOlder={handleLoadOlder}
        platform={context.platform}
        syncing={syncing}
      />

      {messages.some((message) => message.status === 'FAILED') ? (
        <div className="space-y-1.5 border-t px-3 py-1.5">
          {messages
            .filter((message) => message.status === 'FAILED')
            .map((message) => (
              <div key={message.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <button
                  type="button"
                  onClick={() => handleRetry(message)}
                  className="text-xs font-medium text-destructive underline-offset-2 hover:underline"
                >
                  Retry “{(message.text ?? '').slice(0, 40)}”
                </button>
                {message.failureCode === 'OUTCOME_UNKNOWN' ? (
                  <span className="text-[11px] text-muted-foreground">delivery unconfirmed — retry checks first</span>
                ) : null}
              </div>
            ))}
        </div>
      ) : null}

      {confirmRetry ? (
        <div className="border-t border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" role="alertdialog" aria-label="Confirm resending an unconfirmed message">
          <p className="font-medium">This message was never confirmed as delivered.</p>
          <p className="mt-0.5">{confirmRetry.detail}</p>
          <div className="mt-1.5 flex gap-2">
            <button
              type="button"
              onClick={() => {
                const failed = messages.find((message) => message.id === confirmRetry.id);
                if (failed) void handleRetry(failed, { confirmAmbiguous: true });
              }}
              className="rounded-md bg-amber-600 px-2.5 py-1 font-medium text-white hover:bg-amber-700"
            >
              The customer did not receive it — send again
            </button>
            <button type="button" onClick={() => setConfirmRetry(null)} className="rounded-md border px-2.5 py-1 font-medium">
              Cancel
            </button>
          </div>
        </div>
      ) : null}

      <ChatComposer sendState={sendState} sending={sending} onSend={handleSend} />
    </div>
  );
}

/** useCallback without dependency-array lint noise for stable handlers. */
function ReactCallbackFix<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = React.useRef(fn);
  ref.current = fn;
  return React.useCallback(((...args: never[]) => ref.current(...args)) as T, []);
}
