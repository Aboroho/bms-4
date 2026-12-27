'use client';

import * as React from 'react';
import { LayoutTemplate, Paperclip, Reply, SendHorizontal, ShieldAlert, X } from 'lucide-react';
import { toast } from 'sonner';
import type { ChatMessageView, ChatSendState } from '../../../shared';
import {
  attachmentAcceptAttribute,
  MAX_ATTACHMENTS_PER_SEND,
  OPERATIONAL_MAX_ATTACHMENT_BYTES,
  type AttachmentKind,
} from '../../../domain/attachment-policy';
import { generateIdempotencyKey } from '@/lib/utils';
import { AttachmentPreviewStrip, type PendingAttachmentPreview } from './attachment-preview-strip';

/**
 * The in-app composer: [Attach] [auto-growing multiline input] [Send].
 *
 * Attachments are staged through the dedicated communications upload
 * endpoint as soon as they are picked (server sniffing + platform limits
 * decide acceptance immediately, with a clear reason on rejection), shown
 * in a preview strip above the input, and sent together with the typed
 * text as one logical message. Enter sends, Shift+Enter inserts a newline.
 * The composer is available whenever the account is connected and the user
 * may send — BMS never pre-blocks on the platforms' 24-hour windows; Meta's
 * own refusal (if any) comes back on the failed message. WhatsApp templates
 * are an explicit toggle, never a forced replacement. A reply target shows
 * as a preview bar above the input (sender + quoted text, cancellable) and
 * rides along with the next send. On mobile the composer docks to the
 * visible viewport bottom (see MobileChatShell/useVisualViewport),
 * safe-area padded.
 */

export type ComposerAttachmentRef = {
  uploadId: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  previewUrl: string | null;
};

export type ComposerSubmit = {
  text: string | null;
  template: { name: string; language: string } | null;
  requestId: string;
  attachments?: ComposerAttachmentRef[];
  /** BMS id of the message being replied to (server re-validates it). */
  replyToMessageId?: string | null;
  /** Display snapshot for the optimistic quoted bubble. */
  reply?: ChatMessageView['reply'];
};

/** The reply preview shown above the input while a reply is armed. */
export type ComposerReplyDraft = {
  messageId: string;
  externalId: string | null;
  senderName: string;
  previewText: string;
  messageType: string;
};

export function ChatComposer({
  conversationId = '',
  sendState,
  sending,
  onSend,
  replyDraft = null,
  onClearReply,
}: {
  /** Needed to stage attachments server-side; optional for isolated renders. */
  conversationId?: string;
  sendState: ChatSendState;
  sending: boolean;
  onSend: (submit: ComposerSubmit) => void;
  /** Armed reply quote (sender + preview) shown above the input. */
  replyDraft?: ComposerReplyDraft | null;
  onClearReply?: () => void;
}) {
  const [text, setText] = React.useState('');
  const [templateName, setTemplateName] = React.useState('');
  const [templateLanguage, setTemplateLanguage] = React.useState('en');
  const [templateMode, setTemplateMode] = React.useState(false);
  const [pending, setPending] = React.useState<PendingAttachmentPreview[]>([]);
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);

  const blocked = !sendState.canSend;
  const isWhatsApp = sendState.platform === 'WHATSAPP';
  const showTemplateForm = templateMode && isWhatsApp && !blocked;

  // Arming a reply moves focus to the input so staff can type immediately.
  // preventScroll: the reply bar/composer are already on screen — never let
  // the browser jump the page (or the message list) to reveal the caret.
  const replyMessageId = replyDraft?.messageId ?? null;
  React.useEffect(() => {
    if (replyMessageId) textareaRef.current?.focus({ preventScroll: true });
  }, [replyMessageId]);
  const uploading = pending.some((item) => item.uploading);
  const readyAttachments = pending.filter((item) => item.uploadId && !item.uploading);

  // Auto-grow the textarea with content (capped by max-height + internal scroll).
  const autoGrow = React.useCallback(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, 112)}px`;
  }, []);
  React.useEffect(() => {
    autoGrow();
  }, [text, autoGrow]);

  const stageFiles = React.useCallback(
    async (files: FileList | File[]) => {
      const picked = [...files];
      if (picked.length === 0) return;
      const room = MAX_ATTACHMENTS_PER_SEND - pending.length;
      if (room <= 0) {
        toast.error(`You can attach at most ${MAX_ATTACHMENTS_PER_SEND} files to one message.`);
        return;
      }
      const accepted = picked.slice(0, room);
      if (picked.length > room) toast.error(`Only the first ${room} file${room === 1 ? '' : 's'} fit — attachments are limited to ${MAX_ATTACHMENTS_PER_SEND} per message.`);
      const staged: Array<{ item: PendingAttachmentPreview; file: File }> = [];
      for (const file of accepted) {
        if (file.size > OPERATIONAL_MAX_ATTACHMENT_BYTES) {
          toast.error(`“${file.name}” is ${(file.size / (1024 * 1024)).toFixed(1)}MB — attachments are limited to ${Math.round(OPERATIONAL_MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB.`);
          continue;
        }
        staged.push({
          file,
          item: {
            uploadId: null,
            localKey: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${file.name}`,
            filename: file.name,
            mimeType: file.type || 'application/octet-stream',
            kind: file.type.startsWith('video/') ? 'video' : file.type.startsWith('audio/') ? 'audio' : 'document',
            sizeBytes: file.size,
            previewUrl: file.type.startsWith('image/') ? URL.createObjectURL(file) : null,
            uploading: true,
          },
        });
      }
      if (staged.length === 0) return;
      setPending((current) => [...current, ...staged.map((entry) => entry.item)]);

      // Upload sequentially — a single rejection reports its own reason and
      // drops only that file; the rest of the batch proceeds.
      for (const { item, file } of staged) {
        try {
          const form = new FormData();
          form.append('file', file);
          const response = await fetch(`/api/communications/conversations/${conversationId}/attachments`, {
            method: 'POST',
            body: form,
          });
          const body = (await response.json().catch(() => null)) as
            | { ok: boolean; data?: { uploadId: string; filename: string; mimeType: string; kind: AttachmentKind; sizeBytes: number }; error?: string }
            | null;
          if (!response.ok || !body?.ok || !body.data) {
            throw new Error(body?.error ?? 'The file could not be attached.');
          }
          const data = body.data;
          setPending((current) =>
            current.map((candidate) =>
              candidate.localKey === item.localKey
                ? { ...candidate, uploadId: data.uploadId, filename: data.filename, mimeType: data.mimeType, kind: data.kind, sizeBytes: data.sizeBytes, uploading: false }
                : candidate,
            ),
          );
        } catch (error) {
          toast.error(error instanceof Error ? error.message : 'The file could not be attached.');
          setPending((current) => {
            const removing = current.find((candidate) => candidate.localKey === item.localKey);
            if (removing?.previewUrl) URL.revokeObjectURL(removing.previewUrl);
            return current.filter((candidate) => candidate.localKey !== item.localKey);
          });
        }
      }
    },
    [conversationId, pending.length],
  );

  const removePending = (localKey: string) => {
    setPending((current) => {
      const removing = current.find((item) => item.localKey === localKey);
      if (removing?.previewUrl) URL.revokeObjectURL(removing.previewUrl);
      return current.filter((item) => item.localKey !== localKey);
    });
  };

  const replyPayload = replyDraft
    ? {
        replyToMessageId: replyDraft.messageId,
        reply: {
          messageId: replyDraft.messageId,
          externalId: replyDraft.externalId,
          senderName: replyDraft.senderName,
          previewText: replyDraft.previewText,
          messageType: replyDraft.messageType,
        },
      }
    : {};

  const submit = () => {
    if (sending || uploading) return;
    if (showTemplateForm) {
      if (!templateName.trim()) return;
      onSend({ text: null, template: { name: templateName.trim(), language: templateLanguage.trim() || 'en' }, requestId: generateIdempotencyKey(), ...replyPayload });
      setTemplateName('');
      return;
    }
    const value = text.trim();
    if ((!value && readyAttachments.length === 0) || blocked) return;
    onSend({
      text: value || null,
      template: null,
      requestId: generateIdempotencyKey(),
      ...replyPayload,
      attachments: readyAttachments.map((item) => ({
        uploadId: item.uploadId!,
        filename: item.filename,
        mimeType: item.mimeType,
        kind: item.kind,
        sizeBytes: item.sizeBytes,
        previewUrl: item.previewUrl,
      })),
    });
    setText('');
    // Preview URLs transfer ownership to the panel’s optimistic bubble;
    // the panel revokes them once the attempt settles.
    setPending([]);
    textareaRef.current?.focus();
  };

  const canSendFreeform = !blocked && !sending && !uploading && (Boolean(text.trim()) || readyAttachments.length > 0);

  return (
    <div
      className="shrink-0 border-t bg-background px-2.5 pt-2"
      style={{ paddingBottom: 'max(0.625rem, env(safe-area-inset-bottom))' }}
      data-chat-composer
    >
      {blocked && sendState.blockedReason ? (
        <p
          className="mb-2 flex items-start gap-1.5 rounded-md border border-amber-300/50 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:border-amber-700/40 dark:bg-amber-950/40 dark:text-amber-200"
          data-chat-blocked-reason
        >
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{sendState.blockedReason}</span>
        </p>
      ) : null}
      {replyDraft && !blocked ? (
        <div
          className="mb-2 flex items-start gap-2 rounded-md border-l-4 border-primary bg-muted/60 px-2.5 py-1.5"
          data-chat-reply-preview
        >
          <Reply className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-semibold leading-tight">{replyDraft.senderName}</p>
            <p className="truncate text-xs leading-snug text-muted-foreground">{replyDraft.previewText}</p>
          </div>
          <button
            type="button"
            onClick={onClearReply}
            className="inline-flex min-h-8 min-w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            aria-label="Cancel reply"
            data-chat-reply-cancel
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>
      ) : null}
      {showTemplateForm ? (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={templateName}
              onChange={(event) => setTemplateName(event.target.value)}
              placeholder="Approved template name"
              className="min-w-0 flex-1 rounded-md border bg-background px-2.5 py-2 text-sm"
              aria-label="WhatsApp approved template name"
            />
            <input
              type="text"
              value={templateLanguage}
              onChange={(event) => setTemplateLanguage(event.target.value)}
              placeholder="en"
              className="w-16 rounded-md border bg-background px-2 py-2 text-sm"
              aria-label="Template language code"
            />
            <button
              type="button"
              onClick={submit}
              disabled={sending || !templateName.trim()}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-50"
            >
              <SendHorizontal className="size-4" aria-hidden /> Send template
            </button>
            <button
              type="button"
              onClick={() => setTemplateMode(false)}
              className="inline-flex min-h-10 items-center rounded-md border px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted"
            >
              Write a message instead
            </button>
          </div>
        </>
      ) : (
        <>
          {isWhatsApp && !blocked ? (
            <div className="mb-1 flex justify-end">
              <button
                type="button"
                onClick={() => setTemplateMode(true)}
                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground hover:bg-muted"
                aria-pressed={templateMode}
                data-chat-template-toggle
              >
                <LayoutTemplate className="size-3.5" aria-hidden /> Send as template
              </button>
            </div>
          ) : null}
          <AttachmentPreviewStrip items={pending} onRemove={removePending} />
          <div className="flex items-end gap-1.5">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={blocked || sending}
              className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md hover:bg-muted disabled:opacity-50"
              aria-label="Attach a file"
              data-chat-attach
            >
              <Paperclip className="size-5" aria-hidden />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept={attachmentAcceptAttribute(sendState.platform)}
              className="hidden"
              aria-label="Choose files to attach"
              onChange={(event) => {
                // Snapshot BEFORE clearing the input: FileList is live, and
                // resetting value="" empties the very list we just captured.
                const picked = event.target.files ? [...event.target.files] : [];
                event.target.value = '';
                if (picked.length > 0) void stageFiles(picked);
              }}
            />
            <textarea
              ref={textareaRef}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
              rows={1}
              disabled={blocked || sending}
              placeholder={blocked ? 'Replying is unavailable' : 'Type a message…'}
              className="max-h-28 min-h-10 flex-1 resize-none overflow-y-auto rounded-md border bg-background px-3 py-2 text-base sm:text-sm disabled:opacity-60"
              aria-label="Message"
            />
            <button
              type="button"
              onClick={submit}
              disabled={!canSendFreeform}
              className="inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
              aria-label="Send message"
              data-chat-send
            >
              <SendHorizontal className="size-4" aria-hidden />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
