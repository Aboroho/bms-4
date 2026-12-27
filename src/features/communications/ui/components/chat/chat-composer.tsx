'use client';

import * as React from 'react';
import { AlertTriangle, SendHorizontal, ShieldAlert } from 'lucide-react';
import type { ChatSendState } from '../../../shared';
import { describeWindowRemaining } from '../../../domain/messaging-policy';
import { generateIdempotencyKey } from '@/lib/utils';

/**
 * The in-app composer. The send state is computed server-side (permission,
 * account connection, platform messaging windows) and rendered as clear,
 * understandable banners — never a silently failing send. On phones the
 * composer sits in the normal flex column at the bottom of a full-height
 * (dvh) chat layout, so it stays reachable above the keyboard while the
 * message list scrolls independently.
 */

export type ComposerSubmit = {
  text: string | null;
  template: { name: string; language: string } | null;
  requestId: string;
};

export function ChatComposer({
  sendState,
  sending,
  onSend,
}: {
  sendState: ChatSendState;
  sending: boolean;
  onSend: (submit: ComposerSubmit) => void;
}) {
  const [text, setText] = React.useState('');
  const [templateName, setTemplateName] = React.useState('');
  const [templateLanguage, setTemplateLanguage] = React.useState('en');
  const textareaRef = React.useRef<HTMLTextAreaElement | null>(null);

  const windowRemaining = React.useMemo(
    () => (sendState.canSend && sendState.windowExpiresAt ? describeWindowRemaining(new Date(sendState.windowExpiresAt)) : null),
    [sendState.canSend, sendState.windowExpiresAt],
  );

  const blocked = !sendState.canSend;
  const showTemplateForm = sendState.templateRequired && sendState.platform === 'WHATSAPP';

  const submit = () => {
    if (sending) return;
    if (showTemplateForm) {
      if (!templateName.trim()) return;
      onSend({ text: null, template: { name: templateName.trim(), language: templateLanguage.trim() || 'en' }, requestId: generateIdempotencyKey() });
      setTemplateName('');
      return;
    }
    const value = text.trim();
    if (!value || blocked) return;
    onSend({ text: value, template: null, requestId: generateIdempotencyKey() });
    setText('');
    textareaRef.current?.focus();
  };

  return (
    <div className="border-t bg-background p-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))]" data-chat-composer>
      {blocked && sendState.blockedReason ? (
        <p
          className="mb-2 flex items-start gap-1.5 rounded-md border border-amber-300/50 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:border-amber-700/40 dark:bg-amber-950/40 dark:text-amber-200"
          data-chat-blocked-reason
        >
          <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span>{sendState.blockedReason}</span>
        </p>
      ) : null}
      {!blocked && windowRemaining ? (
        <p className="mb-1.5 flex items-center gap-1 text-[11px] text-muted-foreground">
          <AlertTriangle className="size-3" aria-hidden />
          {windowRemaining} — outside Meta’s 24-hour reply window this composer locks automatically.
        </p>
      ) : null}
      {showTemplateForm ? (
        <>
          <p className="mb-2 flex items-start gap-1.5 rounded-md border border-amber-300/50 bg-amber-50 px-2.5 py-2 text-xs text-amber-900 dark:border-amber-700/40 dark:bg-amber-950/40 dark:text-amber-200">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {sendState.windowExpiresAt
                ? 'The 24-hour WhatsApp customer service window has closed. WhatsApp only delivers an approved template message until the customer replies — enter a template that is approved for this number.'
                : 'No customer message has been captured in this conversation yet, so there is no open 24-hour window. WhatsApp requires an approved template message to start the conversation — enter a template that is approved for this number.'}
            </span>
          </p>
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
          </div>
        </>
      ) : (
        <div className="flex items-end gap-2">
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
            placeholder={blocked ? 'Replying is currently unavailable' : 'Type a message…'}
            className="max-h-28 min-h-10 flex-1 resize-none rounded-md border bg-background px-3 py-2 text-sm disabled:opacity-60"
            aria-label="Message"
          />
          <button
            type="button"
            onClick={submit}
            disabled={blocked || sending || !text.trim()}
            className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-md bg-primary px-3 py-2 text-primary-foreground disabled:opacity-50"
            aria-label="Send message"
            data-chat-send
          >
            <SendHorizontal className="size-4" aria-hidden />
          </button>
        </div>
      )}
    </div>
  );
}
