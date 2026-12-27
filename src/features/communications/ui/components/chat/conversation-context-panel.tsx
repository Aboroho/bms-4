'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ExternalLink, Loader2, Package, RefreshCw, User, UserRoundPlus, Unplug } from 'lucide-react';
import { toast } from 'sonner';
import type { ConversationContextView } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';
import { retryMessengerProfileAction } from '../../../server/actions';

/**
 * The customer/order context panel next to the open conversation: who this is,
 * the linked customer and order, and the relevant actions — including the
 * existing external "open in Meta Business Suite" link, which remains an
 * OPTIONAL external action next to the in-app chat, never a replacement.
 */

export function ConversationContextPanel({
  context,
  compact = false,
}: {
  context: ConversationContextView;
  /** Compact (mobile): the same context in a tighter panel. The manual
   *  Messenger name retry is desktop-only and never renders in compact mode. */
  compact?: boolean;
}) {
  const router = useRouter();
  const [retryingName, setRetryingName] = React.useState(false);
  const [nameLookupNote, setNameLookupNote] = React.useState<string | null>(null);

  const nameMissing = !context.identityName || context.identityName.trim().length === 0;
  const canRetryNameLookup = !compact && context.platform === 'MESSENGER' && nameMissing && context.accountConnected;

  const handleRetryNameLookup = async () => {
    if (retryingName) return;
    setRetryingName(true);
    setNameLookupNote(null);
    try {
      const result = await retryMessengerProfileAction({ conversationId: context.id });
      if (!result.ok) {
        toast.error(result.error);
        setNameLookupNote(result.error);
        return;
      }
      if (result.data.outcome === 'updated') {
        toast.success(`Customer name updated: ${result.data.displayName}`);
        router.refresh();
      } else if (result.data.outcome === 'already-present') {
        router.refresh();
      } else {
        // unavailable / in-progress / error: keep the name missing, explain why.
        setNameLookupNote(result.data.message);
        toast(result.data.message);
      }
    } catch {
      const message = 'The customer name lookup could not run. Please try again.';
      setNameLookupNote(message);
      toast.error(message);
    } finally {
      setRetryingName(false);
    }
  };

  return (
    <div className={compact ? 'space-y-3' : 'space-y-4 p-3'} data-conversation-context>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Contact</p>
        <p className="mt-1 break-words text-sm font-medium">{context.identityName ?? 'Unknown profile'}</p>
        {canRetryNameLookup ? (
          <div className="mt-1.5">
            <button
              type="button"
              onClick={handleRetryNameLookup}
              disabled={retryingName}
              className="inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-xs font-medium hover:bg-accent disabled:opacity-60"
            >
              {retryingName ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <RefreshCw className="size-3.5" aria-hidden />}
              {retryingName ? 'Looking up name…' : 'Retry name lookup'}
            </button>
            {nameLookupNote ? <p className="mt-1 text-xs text-muted-foreground">{nameLookupNote}</p> : null}
          </div>
        ) : null}
        {context.identityUsername ? <p className="break-words text-xs text-muted-foreground">@{context.identityUsername}</p> : null}
        <p className="break-all font-mono text-xs text-muted-foreground">{context.externalUserId}</p>
        <p className="mt-1 text-xs text-muted-foreground">
          {PLATFORM_SHORT_LABELS[context.platform]} · {context.accountDisplayName} · {context.storeName}
        </p>
        {!context.accountConnected ? (
          <p className="mt-1 inline-flex items-center gap-1 rounded bg-destructive/10 px-1.5 py-0.5 text-[11px] font-medium text-destructive">
            <Unplug className="size-3" aria-hidden /> Account disconnected
          </p>
        ) : null}
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Customer</p>
        {context.customer ? (
          <Link href={`/customers/${context.customer.id}`} className="mt-1 flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline">
            <User className="size-3.5" aria-hidden />
            <span className="break-words">{context.customer.name}</span>
          </Link>
        ) : (
          <div className="mt-1 text-sm text-muted-foreground">
            <p>Not linked to a customer yet.</p>
            {context.canManageIdentities ? (
              <Link href="/customers" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-primary underline-offset-4 hover:underline">
                <UserRoundPlus className="size-3.5" aria-hidden /> Link from the customer page
              </Link>
            ) : null}
          </div>
        )}
      </div>

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Order</p>
        {context.order ? (
          <Link href={`/orders/${context.order.id}`} className="mt-1 flex items-center gap-1.5 text-sm font-medium text-primary underline-offset-4 hover:underline">
            <Package className="size-3.5" aria-hidden />
            <span className="break-words">{context.order.code}</span>
          </Link>
        ) : (
          <p className="mt-1 text-sm text-muted-foreground">
            No order linked. Send <span className="font-mono text-xs">ordercode:&lt;order code&gt;</span> — the human-readable code shown on the order in BMS (e.g.
            ORD-000123) — from Meta Business Suite or the chat composer to link one automatically.
          </p>
        )}
      </div>

      {context.inboxUrl ? (
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">External</p>
          <a
            href={context.inboxUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="mt-1 inline-flex items-center gap-1 text-sm font-medium text-primary underline-offset-4 hover:underline"
          >
            Open in Meta Inbox <ExternalLink className="size-3.5" aria-hidden />
          </a>
          {context.inboxBusinessIdMissing ? (
            <p className="mt-1 text-xs text-warning">
              This link opens the asset inbox, not the business inbox — no Meta Business ID is set for this account. Add one under Settings → Meta
              → the account’s “Details &amp; settings”.
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
