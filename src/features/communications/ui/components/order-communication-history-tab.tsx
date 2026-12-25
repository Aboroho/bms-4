'use client';

import * as React from 'react';

import { Button } from '@/components/ui/button';
import { orderCommunicationHistoryAction } from '@/features/communications/server/actions';
import type { CommunicationHistoryView } from '@/features/communications/application/queries/communication-history';
import { CommunicationHistoryList } from './communication-history';

/**
 * The order page's Communication tab, loaded on demand.
 *
 * This panel used to be rendered eagerly on the server: every order-detail
 * page load paid for the linked conversations, their messages and their
 * attachments (8 database statements plus the mapping work) whether or not
 * anyone ever opened the tab. Now the page only probes whether any history
 * exists (`orderHasCommunicationHistory`), and this component fetches the
 * history the first time the tab is shown — Radix mounts tab content when it
 * becomes active, so the effect below is the "tab opened" signal. A skeleton
 * shows meanwhile, and a failure offers a retry without disturbing the rest
 * of the page.
 *
 * The loaded result is cached for the page session (keyed by order), so
 * switching away and back does not re-read the database; concurrent mounts
 * share one in-flight request. Authorization is enforced by the server action
 * on every fetch — the cache only ever holds a result this session was
 * already authorized to see.
 */

const historyCache = new Map<string, CommunicationHistoryView>();
const inFlight = new Map<string, Promise<CommunicationHistoryView>>();

function loadOrderHistory(orderId: string): Promise<CommunicationHistoryView> {
  const cached = historyCache.get(orderId);
  if (cached) return Promise.resolve(cached);
  const pending = inFlight.get(orderId);
  if (pending) return pending;
  const request = (async () => {
    const result = await orderCommunicationHistoryAction(orderId);
    if (!result.ok) throw new Error(result.error);
    historyCache.set(orderId, result.data);
    return result.data;
  })().finally(() => {
    inFlight.delete(orderId);
  });
  inFlight.set(orderId, request);
  return request;
}

export function OrderCommunicationHistoryTab({
  orderId,
  openChatFrom,
}: {
  orderId: string;
  /** Internal path of the page rendering this history (for "Open chat" links). */
  openChatFrom?: string;
}) {
  const [history, setHistory] = React.useState<CommunicationHistoryView | null>(() => historyCache.get(orderId) ?? null);
  const [error, setError] = React.useState<string | null>(null);
  const [attempt, setAttempt] = React.useState(0);

  React.useEffect(() => {
    let cancelled = false;
    loadOrderHistory(orderId)
      .then((result) => {
        if (!cancelled) {
          setHistory(result);
          setError(null);
        }
      })
      .catch((failure: unknown) => {
        if (!cancelled) setError(failure instanceof Error ? failure.message : 'Could not load the communication history.');
      });
    return () => {
      cancelled = true;
    };
  }, [orderId, attempt]);

  if (history) {
    return (
      <CommunicationHistoryList
        conversations={history.conversations}
        openChatFrom={openChatFrom}
        emptyDescription="No captured conversations are linked to this order."
      />
    );
  }

  if (error) {
    return (
      <div className="space-y-2 rounded-md border p-4" role="alert">
        <p className="text-sm font-medium">Could not load the communication history</p>
        <p className="text-sm text-muted-foreground">{error}</p>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => {
            setError(null);
            setAttempt((value) => value + 1);
          }}
        >
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading communication history">
      <div className="h-20 animate-pulse rounded-md bg-muted" />
      <div className="h-20 animate-pulse rounded-md bg-muted" />
      <span className="sr-only">Loading communication history…</span>
    </div>
  );
}
