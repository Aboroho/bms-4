import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { CHAT_POLL_INTERVAL_MS, useConversationPolling, type PollResult } from '@/features/communications/ui/hooks/use-conversation-polling';

/*
 * The focused-chat polling contract:
 *  - a poll every 5 seconds while the chat is open and the tab is visible;
 *  - hidden tab → polling pauses completely, visible again → immediate poll;
 *  - overlapping requests are impossible (a tick during an in-flight request
 *    is skipped) and stale responses are discarded;
 *  - errors back the interval off instead of hammering the server.
 */

type FetchMock = ReturnType<typeof vi.fn>;

function Harness({ conversationId, enabled, onUpdate }: { conversationId: string; enabled: boolean; onUpdate: (result: PollResult) => void }) {
  useConversationPolling({ conversationId, enabled, onUpdate });
  return null;
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
  document.dispatchEvent(new Event('visibilitychange'));
}

let fetchMock: FetchMock;

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility('visible');
  fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true, messages: [], serverTime: new Date().toISOString() }),
  }));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('useConversationPolling', () => {
  it('polls every 5 seconds while enabled and visible, with an incremental cursor', async () => {
    const onUpdate = vi.fn();
    render(<Harness conversationId="conv-1" enabled onUpdate={onUpdate} />);
    expect(fetchMock).not.toHaveBeenCalled(); // nothing fires immediately on mount

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]![0])).toBe('/api/communications/conversations/conv-1/messages?');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    // The second poll carries the serverTime cursor from the first response.
    expect(String(fetchMock.mock.calls[1]![0])).toContain('since=');
    expect(onUpdate).toHaveBeenCalledTimes(2);
  });

  it('stops polling when disabled (chat closed)', async () => {
    render(<Harness conversationId="conv-1" enabled={false} onUpdate={vi.fn()} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS * 3);
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('pauses completely while the tab is hidden and polls immediately when visible again', async () => {
    render(<Harness conversationId="conv-1" enabled onUpdate={vi.fn()} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      setVisibility('hidden');
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS * 5);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1); // hidden: nothing

    await act(async () => {
      setVisibility('visible');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2); // immediate refresh on return
  });

  it('never overlaps requests: a slow request blocks the next tick', async () => {
    let resolveFirst: (() => void) | null = null;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = () => resolve({ ok: true, json: async () => ({ ok: true, messages: [], serverTime: new Date().toISOString() }) });
        }),
    );
    render(<Harness conversationId="conv-1" enabled onUpdate={vi.fn()} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Three more ticks while the first request is still in flight — skipped.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS * 3);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveFirst!();
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('backs off after errors instead of hammering the server', async () => {
    fetchMock.mockRejectedValue(new Error('network down'));
    render(<Harness conversationId="conv-1" enabled onUpdate={vi.fn()} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // After one error the next attempt waits 10s, not 5s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(CHAT_POLL_INTERVAL_MS);
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
