import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import { OrderCommunicationHistoryTab } from '@/features/communications/ui/components/order-communication-history-tab';
import type { CommunicationHistoryView } from '@/features/communications/application/queries/communication-history';

/**
 * The order page's Communication tab loads its history on demand: the server
 * action fires when the tab mounts, a skeleton shows meanwhile, switching away
 * and back reuses the session cache instead of refetching, and a failure can be
 * retried without leaving the page.
 */

const actionState = vi.hoisted(() => ({
  impl: null as null | ((orderId: string) => Promise<unknown>),
  calls: [] as string[],
}));

vi.mock('@/features/communications/server/actions', () => ({
  orderCommunicationHistoryAction: async (orderId: string) => {
    actionState.calls.push(orderId);
    if (!actionState.impl) throw new Error('no impl');
    return actionState.impl(orderId);
  },
}));

const view = (text: string): CommunicationHistoryView => ({
  canManageIdentities: false,
  conversations: [
    {
      id: 'conv-1',
      platform: 'MESSENGER',
      accountName: 'Page',
      accountDisplayName: 'Page',
      storeName: 'Dhaka Store',
      identityName: 'Buyer',
      identityUsername: null,
      externalUserId: 'psid-1',
      lastMessageAt: '2026-12-20T10:00:00.000Z',
      lastMessagePreview: text,
      inboxUrl: null,
        inboxBusinessIdMissing: false,
      messages: [
        { id: 'msg-1', direction: 'INBOUND', messageType: 'text', text, sentAt: '2026-12-20T09:00:00.000Z', attachments: [] },
      ],
    },
  ],
});

beforeEach(() => {
  actionState.calls.length = 0;
  actionState.impl = async () => ({ ok: true, data: view('Where is my order?') });
});

afterEach(() => cleanup());

describe('OrderCommunicationHistoryTab', () => {
  it('shows a loading state, then the conversation once the action resolves', async () => {
    render(<OrderCommunicationHistoryTab orderId="order-1" />);
    expect(screen.getByText(/Loading communication history/)).toBeTruthy();

    expect(await screen.findByText('Where is my order?')).toBeTruthy();
    expect(actionState.calls).toEqual(['order-1']);
  });

  it('serves a remount from the session cache without a second request', async () => {
    const first = render(<OrderCommunicationHistoryTab orderId="order-2" />);
    expect(await screen.findByText('Where is my order?')).toBeTruthy();
    first.unmount();

    render(<OrderCommunicationHistoryTab orderId="order-2" />);
    // Cached synchronously — no skeleton, no new call.
    expect(screen.getByText('Where is my order?')).toBeTruthy();
    expect(actionState.calls).toEqual(['order-2']);
  });

  it('offers a retry after a failed load and recovers', async () => {
    let attempts = 0;
    actionState.impl = async () => {
      attempts += 1;
      return attempts === 1 ? { ok: false, error: 'Network down' } : { ok: true, data: view('Recovered message') };
    };

    render(<OrderCommunicationHistoryTab orderId="order-3" />);
    expect(await screen.findByText(/Could not load the communication history/)).toBeTruthy();
    expect(screen.getByText('Network down')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Recovered message')).toBeTruthy();
    expect(attempts).toBe(2);
  });

  it('does not refetch across tabs for different orders', async () => {
    render(<OrderCommunicationHistoryTab orderId="order-4" />);
    expect(await screen.findByText('Where is my order?')).toBeTruthy();
    cleanup();

    actionState.impl = async () => ({ ok: true, data: view('') });
    render(<OrderCommunicationHistoryTab orderId="order-5" />);
    await waitFor(() => expect(actionState.calls).toEqual(['order-4', 'order-5']));
  });
});
