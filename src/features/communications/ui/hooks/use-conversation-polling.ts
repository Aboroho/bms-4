'use client';

import * as React from 'react';
import type { ChatMessageView } from '../../shared';

/**
 * Focused-chat polling: every 5 seconds while the chat is open AND the tab is
 * visible, fetch only messages created/changed after the last cursor. The
 * hook guarantees:
 *
 *  - no overlapping requests (a tick is skipped while one is in flight);
 *  - obsolete requests are aborted and stale responses discarded;
 *  - polling pauses completely when the tab is hidden or the hook is disabled
 *    (chat closed) and resumes with an immediate poll when visible again;
 *  - consecutive errors back the interval off (5s → 10s → … capped at 60s)
 *    and reset on success.
 *
 * Everything is database-backed — this never calls Meta APIs.
 */

export const CHAT_POLL_INTERVAL_MS = 5000;
const MAX_BACKOFF_MS = 60_000;

export type PollResult = {
  messages: ChatMessageView[];
  serverTime: string;
};

export function useConversationPolling(options: {
  conversationId: string | null;
  enabled: boolean;
  /** Called with each incremental batch (already filtered by the server). */
  onUpdate: (result: PollResult) => void;
  /** Called when a poll fails (for a subtle connection warning). */
  onError?: (error: unknown) => void;
}): { refresh: () => void } {
  const { conversationId, enabled, onUpdate, onError } = options;
  const onUpdateRef = React.useRef(onUpdate);
  const onErrorRef = React.useRef(onError);
  onUpdateRef.current = onUpdate;
  onErrorRef.current = onError;

  const cursorRef = React.useRef<string | null>(null);
  const inFlightRef = React.useRef<AbortController | null>(null);
  const requestSeqRef = React.useRef(0);
  const errorsRef = React.useRef(0);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  const poll = React.useCallback(async () => {
    if (!conversationId) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
    if (inFlightRef.current) return; // never overlap
    const controller = new AbortController();
    inFlightRef.current = controller;
    const seq = ++requestSeqRef.current;
    try {
      const params = new URLSearchParams();
      if (cursorRef.current) params.set('since', cursorRef.current);
      const response = await fetch(`/api/communications/conversations/${conversationId}/messages?${params.toString()}`, {
        signal: controller.signal,
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`Poll failed with ${response.status}`);
      const body = (await response.json()) as { ok: boolean; messages: ChatMessageView[]; serverTime: string };
      if (seq !== requestSeqRef.current) return; // stale — a newer request superseded this one
      errorsRef.current = 0;
      cursorRef.current = body.serverTime;
      onUpdateRef.current({ messages: body.messages ?? [], serverTime: body.serverTime });
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return;
      errorsRef.current = Math.min(errorsRef.current + 1, 4);
      onErrorRef.current?.(error);
    } finally {
      if (inFlightRef.current === controller) inFlightRef.current = null;
    }
  }, [conversationId]);

  // Schedule loop: a self-rescheduling timeout so backoff can stretch the gap.
  React.useEffect(() => {
    if (!enabled || !conversationId) return;
    let cancelled = false;

    const schedule = () => {
      if (cancelled) return;
      const delay = Math.min(CHAT_POLL_INTERVAL_MS * 2 ** errorsRef.current, MAX_BACKOFF_MS);
      timerRef.current = setTimeout(async () => {
        await poll();
        schedule();
      }, delay);
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        // Immediate refresh on return, then resume the loop.
        void poll();
      } else if (timerRef.current) {
        // Hidden: cancel the pending tick entirely — no polling in background.
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
    const resumeOnVisible = () => {
      if (document.visibilityState === 'visible' && !timerRef.current && !cancelled) {
        schedule();
      }
    };
    const visibilityHandler = () => {
      onVisibilityChange();
      resumeOnVisible();
    };

    if (typeof document === 'undefined' || document.visibilityState === 'visible') {
      schedule();
    }
    document.addEventListener('visibilitychange', visibilityHandler);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', visibilityHandler);
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      inFlightRef.current?.abort();
      inFlightRef.current = null;
    };
  }, [enabled, conversationId, poll]);

  // Reset the cursor when the conversation changes (never mix cursors).
  React.useEffect(() => {
    cursorRef.current = null;
    errorsRef.current = 0;
    inFlightRef.current?.abort();
    inFlightRef.current = null;
  }, [conversationId]);

  const refresh = React.useCallback(() => {
    void poll();
  }, [poll]);

  return { refresh };
}
