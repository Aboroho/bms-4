'use client';

import * as React from 'react';
import Link from 'next/link';
import { ExternalLink, Package, User, UserRoundPlus, Unplug } from 'lucide-react';
import type { ConversationContextView } from '../../../shared';
import { PLATFORM_SHORT_LABELS } from '../../../shared';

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
  compact?: boolean;
}) {
  return (
    <div className={compact ? 'space-y-3' : 'space-y-4 p-3'} data-conversation-context>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Contact</p>
        <p className="mt-1 break-words text-sm font-medium">{context.identityName ?? 'Unknown profile'}</p>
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
        </div>
      ) : null}
    </div>
  );
}
