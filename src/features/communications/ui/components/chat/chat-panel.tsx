'use client';

import * as React from 'react';
import { AlertTriangle, History, RefreshCcw, Unplug, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ChatMessageView, ChatSendState, ConversationContextView } from '../../../shared';
import { retryConversationMessageAction, sendConversationMessageAction, syncConversationHistoryAction } from '../../../server/actions';
import { useConversationPolling } from '../../hooks/use-conversation-polling';
import { replyPreviewText, replySenderLabel } from '../../../domain/reply-preview';
import { ChatMessageList } from './chat-message-list';
import { ChatComposer, type ComposerReplyDraft, type ComposerSubmit } from './chat-composer';
import { ChatHeader } from './chat-header';
import { ConversationContextPanel } from './conversation-context-panel';

/**
 * One open conversation: history, composer, live updates.
 *
 * The SAME component serves the global inbox and the contextual customer/order
 * chat — there is no second implementation. Live updates come from the
 * database-backed 5-second poll (never Meta APIs); sends go through the
 * server action with an idempotency request id, an optimistic bubble
 * (including local attachment previews) and a clear failed state with retry.
 * Attachment sends fan out server-side into one lifecycle unit per file;
 * the poll then delivers the authoritative rows.
 */

function mergeMessages(current: ChatMessageView[], incoming: ChatMessageView[]): ChatMessageView[] {
  if (incoming.length === 0) return current;
  const byId = new Map(current.map((message) => [message.id, message]));
  for (const message of incoming) byId.set(message.id, message);
  return [...byId.values()].sort((a, b) => (a.sentAt === b.sentAt ? a.id.localeCompare(b.id) : a.sentAt.localeCompare(b.sentAt)));
}

function revokeSubmitPreviews(submit: ComposerSubmit | undefined): void {
  for (const attachment of submit?.attachments ?? []) {
    if (attachment.previewUrl) URL.revokeObjectURL(attachment.previewUrl);
  }
}

export function ChatPanel({
  context,
  initialMessages,
  initialHasOlderLocally,
  initialSendState,
  onBack,
  backLabel,
  backLabelVisible = false,
  showContextButton = false,
  onActivity,
}: {
  context: ConversationContextView;
  initialMessages: ChatMessageView[];
  initialHasOlderLocally: boolean;
  initialSendState: ChatSendState;
  /** Shows the header back button (mobile inbox pane / contextual origin). */
  onBack?: () => void;
  backLabel?: string;
  backLabelVisible?: boolean;
  /** Shows the header info button opening the mobile context sheet. */
  showContextButton?: boolean;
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
  const [contextOpen, setContextOpen] = React.useState(false);
  const [replyTarget, setReplyTarget] = React.useState<ComposerReplyDraft | null>(null);
  const pendingRef = React.useRef(new Map<string, { optimisticId: string; submit: ComposerSubmit }>()); // requestId -> optimistic attempt
  const readMarkedAtRef = React.useRef(0);

  // Reset when the user switches conversations inside the inbox.
  React.useEffect(() => {
    setMessages(initialMessages);
    setSendState(initialSendState);
    setHasOlderLocally(initialHasOlderLocally);
    for (const pending of pendingRef.current.values()) revokeSubmitPreviews(pending.submit);
    pendingRef.current.clear();
    readMarkedAtRef.current = 0;
    setContextOpen(false);
    setReplyTarget(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [context.id]);

  // Revoke any still-pending local preview URLs on unmount.
  React.useEffect(() => {
    const pending = pendingRef.current;
    return () => {
      for (const entry of pending.values()) revokeSubmitPreviews(entry.submit);
      pending.clear();
    };
  }, []);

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

  /**
   * Arms a quoted reply to the chosen message. The preview snapshot is built
   * here from the loaded message; the server re-derives it from the stored
   * row at send time (the client snapshot is display-only).
   */
  const handleSelectReply = React.useCallback(
    (message: ChatMessageView) => {
      setReplyTarget({
        messageId: message.id,
        externalId: message.externalMessageId ?? null,
        senderName: replySenderLabel({
          direction: message.direction,
          sentByName: message.sentByName,
          customerDisplayName: message.direction === 'INBOUND' ? (context.identityName ?? context.identityUsername) : null,
        }),
        previewText: replyPreviewText(message),
        messageType: message.messageType,
      });
    },
    [context.identityName, context.identityUsername],
  );

  const handleSend = ReactCallbackFix(async (submit: ComposerSubmit) => {
    setSending(true);
    const optimisticId = `local:${submit.requestId}`;
    pendingRef.current.set(submit.requestId, { optimisticId, submit });
    const attachments = submit.attachments ?? [];
    const optimistic: ChatMessageView = {
      id: optimisticId,
      direction: 'OUTBOUND',
      status: 'SENDING',
      messageType: submit.template ? 'template' : (attachments[0]?.kind ?? 'text'),
      text: submit.text ?? (submit.template ? `[template: ${submit.template.name}]` : null),
      sentAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      sentByName: 'You',
      failureMessage: null,
      failureCode: null,
      templateName: submit.template?.name ?? null,
      templateLanguageCode: submit.template?.language ?? null,
      externalMessageId: null,
      reply: submit.reply ?? null,
      attachments: attachments.map((attachment, index) => ({
        id: `local-att:${submit.requestId}:${index}`,
        type: attachment.kind,
        filename: attachment.filename,
        url: attachment.previewUrl,
        mimeType: attachment.mimeType,
        sizeBytes: attachment.sizeBytes,
      })),
    };
    setMessages((current) => mergeMessages(current, [optimistic]));
    try {
      const result = await sendConversationMessageAction({
        conversationId: context.id,
        requestId: submit.requestId,
        text: submit.text,
        template: submit.template,
        ...(attachments.length > 0 ? { attachments: attachments.map((attachment) => ({ uploadId: attachment.uploadId })) } : {}),
        ...(submit.replyToMessageId ? { replyToMessageId: submit.replyToMessageId } : {}),
      });
      if (result.ok) {
        const sent = result.data;
        // Drop the optimistic bubble — authoritative rows arrive via refresh.
        setMessages((current) => current.filter((message) => message.id !== optimisticId));
        pendingRef.current.delete(submit.requestId);
        revokeSubmitPreviews(submit);
        if (attachments.length > 0) {
          const units = sent.messages ?? [sent];
          const failedUnit = units.find((unit) => unit.status === 'FAILED');
          // Reply preview clears only on a fully successful send; any failed
          // unit keeps it armed so the retry still quotes the same message.
          if (!failedUnit) setReplyTarget(null);
          if (failedUnit) {
            toast.error(
              failedUnit.failureCode === 'OUTCOME_UNKNOWN'
                ? 'Meta could not confirm whether an attachment was delivered — Retry checks first.'
                : (failedUnit.failureMessage ?? 'An attachment could not be sent.'),
            );
          }
          refresh();
          onActivity?.();
        } else if (sent.status === 'FAILED') {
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
                attachments: [],
              },
            ]),
          );
          toast.error(
            sent.failureCode === 'OUTCOME_UNKNOWN'
              ? 'Meta could not confirm whether this message was delivered — use Retry, which checks first.'
              : (sent.failureMessage ?? 'The message could not be sent.'),
          );
        } else {
          // Successful send consumes the armed reply; failures keep it (above).
          setReplyTarget(null);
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
   * Retries a failed message through the server command: definitive failures
   * become a NEW linked attempt (same idempotency key is never reused for a
   * second send); ambiguous outcomes are reconciled against the echo first
   * and only resent after explicit staff confirmation.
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

  const title = context.identityName ?? context.identityUsername ?? context.externalUserId;

  return (
    <div className="flex h-full min-h-0 flex-col" data-chat-panel={context.id}>
      <ChatHeader
        title={title}
        subtitle={`${context.accountDisplayName} · ${context.storeName}`}
        platform={context.platform}
        accountConnected={context.accountConnected}
        onBack={onBack}
        backLabel={backLabel}
        backLabelVisible={backLabelVisible}
        onInfo={showContextButton ? () => setContextOpen(true) : undefined}
        actions={
          <>
            <button
              type="button"
              onClick={handleSync}
              disabled={syncing || context.platform === 'WHATSAPP'}
              title={context.platform === 'WHATSAPP' ? 'The WhatsApp Cloud API provides no chat history' : 'Pull recent history from Meta'}
              className="inline-flex min-h-9 items-center gap-1 rounded-md px-2 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted disabled:opacity-50"
            >
              <History className="size-3.5" aria-hidden />
              <span className="hidden sm:inline">{syncing ? 'Syncing…' : 'Sync history'}</span>
            </button>
            <button
              type="button"
              onClick={refresh}
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted"
              aria-label="Refresh conversation"
            >
              <RefreshCcw className="size-3.5" aria-hidden />
            </button>
          </>
        }
      />

      {!context.accountConnected ? (
        <p className="flex shrink-0 items-start gap-1.5 border-b bg-destructive/10 px-3 py-2 text-xs text-destructive" data-chat-disconnected>
          <Unplug className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>This conversation’s connected account is disconnected — history stays readable, but sending and syncing are disabled until it is reconnected on the Meta settings page.</span>
        </p>
      ) : null}
      {pollError ? (
        <p className="flex shrink-0 items-center gap-1.5 border-b bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900 dark:bg-amber-950/40 dark:text-amber-200">
          <AlertTriangle className="size-3" aria-hidden /> Live updates are retrying…
        </p>
      ) : null}

      <ChatMessageList
        messages={messages}
        hasOlderLocally={hasOlderLocally}
        loadingOlder={loadingOlder}
        onLoadOlder={handleLoadOlder}
        onRetry={handleRetry}
        onReply={handleSelectReply}
        platform={context.platform}
        syncing={syncing}
      />

      {messages.some((message) => message.status === 'FAILED') ? (
        <div className="shrink-0 space-y-1.5 border-t px-3 py-1.5">
          {messages
            .filter((message) => message.status === 'FAILED')
            .map((message) => (
              <div key={message.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                <button
                  type="button"
                  onClick={() => handleRetry(message)}
                  className="text-xs font-medium text-destructive underline-offset-2 hover:underline"
                >
                  Retry “{(message.text?.trim() ? message.text.slice(0, 40) : message.attachments[0]?.filename ?? 'attachment')}”
                </button>
                {message.failureCode === 'OUTCOME_UNKNOWN' ? (
                  <span className="text-[11px] text-muted-foreground">delivery unconfirmed — retry checks first</span>
                ) : null}
              </div>
            ))}
        </div>
      ) : null}

      {confirmRetry ? (
        <div className="shrink-0 border-t border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200" role="alertdialog" aria-label="Confirm resending an unconfirmed message">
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

      <ChatComposer
        conversationId={context.id}
        sendState={sendState}
        sending={sending}
        onSend={handleSend}
        replyDraft={replyTarget}
        onClearReply={() => setReplyTarget(null)}
      />

      {contextOpen && showContextButton ? (
        <ContextSheet context={context} onClose={() => setContextOpen(false)} />
      ) : null}
    </div>
  );
}

/**
 * Mobile context sheet: customer/order details and links, kept OFF the
 * permanent chat chrome and reached via the header info button.
 */
function ContextSheet({ context, onClose }: { context: ConversationContextView; onClose: () => void }) {
  const [open, setOpen] = React.useState(false);
  React.useEffect(() => {
    const frame = requestAnimationFrame(() => setOpen(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const close = React.useCallback(() => {
    setOpen(false);
    window.setTimeout(onClose, 180);
  }, [onClose]);
  React.useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [close]);

  return (
    <div className="fixed inset-0 z-[55] lg:hidden" role="dialog" aria-modal="true" aria-label="Conversation details" data-chat-context-sheet>
      <button
        type="button"
        aria-label="Close conversation details"
        onClick={close}
        className={`absolute inset-0 bg-black/40 transition-opacity duration-200 motion-reduce:transition-none ${open ? 'opacity-100' : 'opacity-0'}`}
      />
      <div
        className={`absolute inset-x-0 bottom-0 max-h-[78%] overflow-y-auto rounded-t-2xl bg-background p-4 pb-[max(1rem,env(safe-area-inset-bottom))] shadow-xl transition-transform duration-200 ease-out motion-reduce:transition-none ${
          open ? 'translate-y-0' : 'translate-y-full'
        }`}
      >
        <div className="mb-3 flex items-center justify-between">
          <p className="text-sm font-semibold">Conversation details</p>
          <button
            type="button"
            onClick={close}
            className="inline-flex size-9 items-center justify-center rounded-md hover:bg-muted"
            aria-label="Close conversation details"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
        <ConversationContextPanel context={context} />
      </div>
    </div>
  );
}

/** useCallback without dependency-array lint noise for stable handlers. */
function ReactCallbackFix<T extends (...args: never[]) => unknown>(fn: T): T {
  const ref = React.useRef(fn);
  ref.current = fn;
  return React.useCallback(((...args: never[]) => ref.current(...args)) as T, []);
}
