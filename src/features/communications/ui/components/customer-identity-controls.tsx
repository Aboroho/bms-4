'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Link2, Unlink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  linkCommunicationIdentityAction,
  unlinkCommunicationIdentityAction,
} from '@/features/communications/server/actions';
import { PLATFORM_SHORT_LABELS, type CommunicationIdentityView } from '@/features/communications/shared';

/**
 * Link/unlink controls for a customer's communication identities.
 *
 * Linking is always explicit: staff pick an unmatched identity (from stores
 * where they hold `communications.identity.manage`) and attach it to THIS
 * customer, or unlink an attached one — reassignment therefore always takes
 * two deliberate steps, never a silent overwrite.
 */
export function CustomerIdentityControls({
  customerId,
  identities,
  linkable,
}: {
  customerId: string;
  identities: CommunicationIdentityView[];
  linkable: CommunicationIdentityView[];
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [choice, setChoice] = React.useState('');

  const run = (fn: () => Promise<{ ok: boolean; error?: string }>, success: string) => {
    startTransition(async () => {
      const result = await fn();
      if (!result.ok) toast.error(result.error ?? 'The action failed.');
      else {
        toast.success(success);
        setChoice('');
        router.refresh();
      }
    });
  };

  return (
    <div className="space-y-2 border-t pt-3">
      <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Linked identities</p>
      {identities.length === 0 ? (
        <p className="text-xs text-muted-foreground">No Messenger/Instagram identity is linked to this customer yet.</p>
      ) : (
        <ul className="space-y-1.5">
          {identities.map((identity) => (
            <li key={identity.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border px-2.5 py-1.5 text-xs">
              <span className="min-w-0 break-words">
                <Badge variant="secondary" className="mr-1.5">{PLATFORM_SHORT_LABELS[identity.platform]}</Badge>
                {identity.displayName ?? 'Unknown profile'}
                {identity.username ? ` · @${identity.username}` : ''} · {identity.accountName} ({identity.storeName})
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="h-7 shrink-0 px-2 text-xs"
                disabled={pending}
                onClick={() => run(() => unlinkCommunicationIdentityAction({ identityId: identity.id }), 'Identity unlinked.')}
              >
                <Unlink className="size-3" /> Unlink
              </Button>
            </li>
          ))}
        </ul>
      )}
      {linkable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={choice}
            onChange={(event) => setChoice(event.target.value)}
            aria-label="Choose an unmatched identity to link"
            className="h-8 min-w-0 flex-1 basis-52 rounded-md border bg-background px-2 text-xs"
          >
            <option value="">Link an unmatched identity…</option>
            {linkable.map((identity) => (
              <option key={identity.id} value={identity.id}>
                {PLATFORM_SHORT_LABELS[identity.platform]} · {identity.displayName ?? 'Unknown'} · {identity.accountName} ({identity.storeName}) · {identity.externalUserId}
              </option>
            ))}
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-8 px-2 text-xs"
            disabled={pending || !choice}
            onClick={() =>
              run(() => linkCommunicationIdentityAction({ identityId: choice, customerId }), 'Identity linked to this customer.')
            }
          >
            <Link2 className="size-3" /> Link
          </Button>
        </div>
      ) : null}
    </div>
  );
}
