import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatMessageList } from '@/features/communications/ui/components/chat/chat-message-list';
import { ChatMessageBubble } from '@/features/communications/ui/components/chat/chat-message-bubble';
import { ChatHeader } from '@/features/communications/ui/components/chat/chat-header';
import { ChatComposer } from '@/features/communications/ui/components/chat/chat-composer';
import { ConversationContextPanel } from '@/features/communications/ui/components/chat/conversation-context-panel';
import { ConversationList } from '@/features/communications/ui/components/inbox/conversation-list';
import { FocusedChat } from '@/features/communications/ui/components/chat/focused-chat';
import type { ChatMessageView, ChatSendState, ConversationContextView, InboxConversationItem } from '@/features/communications/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
type RetryNameResult =
  | { ok: true; data: { outcome: 'updated'; displayName: string } | { outcome: 'already-present'; displayName: string } | { outcome: 'in-progress' | 'unavailable' | 'error'; message: string } }
  | { ok: false; error: string };
const mocks = vi.hoisted(() => ({
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastPlain: vi.fn(),
  retryNameAction: vi.fn<(input: { conversationId: string }) => Promise<RetryNameResult>>(async () => ({
    ok: true,
    data: { outcome: 'updated', displayName: 'Ayesha Rahman' },
  })),
}));
const { toastSuccess, toastError, toastPlain, retryNameAction } = mocks;
vi.mock('sonner', () => ({
  toast: Object.assign(mocks.toastPlain, { success: mocks.toastSuccess, error: mocks.toastError }),
}));
vi.mock('@/features/communications/server/actions', () => ({
  sendConversationMessageAction: vi.fn(),
  retryConversationMessageAction: vi.fn(),
  syncConversationHistoryAction: vi.fn(),
  retryMessengerProfileAction: (input: { conversationId: string }) => mocks.retryNameAction(input),
}));

afterEach(() => cleanup());

function message(overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return {
    id: 'msg-1',
    direction: 'INBOUND',
    status: 'RECEIVED',
    messageType: 'text',
    text: 'Hello',
    sentAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    sentByName: null,
    failureMessage: null,
    failureCode: null,
    templateName: null,
    templateLanguageCode: null,
    externalMessageId: 'mid-1',
    attachments: [],
    ...overrides,
  };
}

function sendState(overrides: Partial<ChatSendState> = {}): ChatSendState {
  return { canSend: true, blockedReason: null, platform: 'MESSENGER', accountConnected: true, ...overrides };
}

function context(overrides: Partial<ConversationContextView> = {}): ConversationContextView {
  return {
    id: 'conv-1',
    platform: 'MESSENGER',
    accountId: 'acc-1',
    accountDisplayName: 'Durponia BD Page',
    accountConnected: true,
    storeId: 'store-1',
    storeName: 'Dhaka Store',
    identityId: 'id-1',
    identityName: 'Rahim Uddin',
    identityUsername: null,
    externalUserId: 'psid-1',
    customer: { id: 'cust-1', name: 'Rahim Uddin', primaryPhone: '017...' },
    order: null,
    inboxUrl: null,
  inboxBusinessIdMissing: false,
    canManageIdentities: false,
    lastInboundAt: '2026-12-20T10:00:00.000Z',
    syncedAt: null,
    hasOlderHistory: false,
    ...overrides,
  };
}

describe('ChatMessageList', () => {
  it('renders direction-labelled bubbles, delivery states and failure reasons inline', () => {
    render(
      <ChatMessageList
        messages={[
          message(),
          message({ id: 'msg-2', direction: 'OUTBOUND', status: 'READ', text: 'Reply read', sentByName: 'Nadia' }),
          message({ id: 'msg-3', direction: 'OUTBOUND', status: 'FAILED', text: 'Broken', failureMessage: 'Meta refused this message: outside the allowed window.' }),
        ]}
        hasOlderLocally={false}
        loadingOlder={false}
        onLoadOlder={() => undefined}
        platform="MESSENGER"
        syncing={false}
      />,
    );
    expect(screen.getByText('Hello')).toBeInTheDocument();
    expect(screen.getByText(/Nadia/)).toBeInTheDocument();
    expect(screen.getByLabelText('Read')).toBeInTheDocument();
    expect(screen.getByText('Meta refused this message: outside the allowed window.')).toBeInTheDocument();
  });

  it('explains WhatsApp history limitations on an empty conversation', () => {
    render(
      <ChatMessageList messages={[]} hasOlderLocally={false} loadingOlder={false} onLoadOlder={() => undefined} platform="WHATSAPP" syncing={false} />,
    );
    expect(screen.getByText(/does not provide older chat history/)).toBeInTheDocument();
  });
});

describe('ChatComposer', () => {
  it('sends typed text with an idempotency request id', () => {
    const onSend = vi.fn();
    render(<ChatComposer sendState={sendState()} sending={false} onSend={onSend} />);
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hi there' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend.mock.calls[0]![0]).toMatchObject({ text: 'Hi there', template: null });
    expect(String(onSend.mock.calls[0]![0].requestId).length).toBeGreaterThanOrEqual(8);
  });

  it('shows the server-computed blocked reason and disables sending', () => {
    render(
      <ChatComposer
        sendState={sendState({ canSend: false, blockedReason: 'You do not have permission to reply in this store.' })}
        sending={false}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByText('You do not have permission to reply in this store.')).toBeInTheDocument();
    expect(screen.getByLabelText('Send message')).toBeDisabled();
    expect(screen.getByLabelText('Message')).toBeDisabled();
  });

  it('never warns about a remaining 24-hour window and stays enabled when permitted + connected', () => {
    // The server no longer reports any window state: however long ago the
    // customer last wrote, the composer is simply available and Meta decides.
    const onSend = vi.fn();
    render(<ChatComposer sendState={sendState({ platform: 'WHATSAPP' })} sending={false} onSend={onSend} />);
    expect(screen.queryByText(/24-hour|24 hour|window/i)).not.toBeInTheDocument();
    const input = screen.getByLabelText('Message');
    expect(input).not.toBeDisabled();
    expect(input.getAttribute('placeholder')).not.toMatch(/24|window/i);
    fireEvent.change(input, { target: { value: 'Still replying' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ text: 'Still replying', template: null });
  });

  it('keeps WhatsApp free text as the default and offers templates only via an explicit toggle', () => {
    const onSend = vi.fn();
    render(<ChatComposer sendState={sendState({ platform: 'WHATSAPP' })} sending={false} onSend={onSend} />);
    // Free-text composer is present by default — never replaced by a form.
    expect(screen.getByLabelText('Message')).toBeInTheDocument();
    expect(screen.queryByLabelText('WhatsApp approved template name')).not.toBeInTheDocument();

    fireEvent.click(screen.getByText(/Send as template/));
    fireEvent.change(screen.getByLabelText('WhatsApp approved template name'), { target: { value: 'order_update' } });
    fireEvent.click(screen.getByText('Send template'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ template: { name: 'order_update', language: 'en' }, text: null });

    // Back to free text with "Write a message instead".
    fireEvent.click(screen.getByText('Write a message instead'));
    expect(screen.getByLabelText('Message')).toBeInTheDocument();
  });

  it('does not offer templates on Messenger/Instagram', () => {
    render(<ChatComposer sendState={sendState({ platform: 'MESSENGER' })} sending={false} onSend={vi.fn()} />);
    expect(screen.queryByText(/Send as template/)).not.toBeInTheDocument();
  });

  it('shows the armed reply preview, cancels it, and attaches reply metadata to the send', () => {
    const onSend = vi.fn();
    const onClearReply = vi.fn();
    const { rerender } = render(
      <ChatComposer
        sendState={sendState()}
        sending={false}
        onSend={onSend}
        replyDraft={{ messageId: 'msg-1', externalId: 'mid-1', senderName: 'Customer', previewText: 'Is my order shipped?', messageType: 'text' }}
        onClearReply={onClearReply}
      />,
    );
    const preview = screen.getByText('Is my order shipped?').closest('[data-chat-reply-preview]');
    expect(preview).not.toBeNull();
    expect(screen.getByText('Customer')).toBeInTheDocument();

    fireEvent.click(screen.getByLabelText('Cancel reply'));
    expect(onClearReply).toHaveBeenCalledTimes(1);

    // Re-arm and send: metadata rides along.
    rerender(
      <ChatComposer
        sendState={sendState()}
        sending={false}
        onSend={onSend}
        replyDraft={{ messageId: 'msg-1', externalId: 'mid-1', senderName: 'Customer', previewText: 'Is my order shipped?', messageType: 'text' }}
        onClearReply={onClearReply}
      />,
    );
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Yes, today' } });
    fireEvent.click(screen.getByLabelText('Send message'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({
      text: 'Yes, today',
      replyToMessageId: 'msg-1',
      reply: { messageId: 'msg-1', externalId: 'mid-1', senderName: 'Customer', previewText: 'Is my order shipped?' },
    });
  });
});

describe('ConversationList', () => {
  const items: InboxConversationItem[] = [
    {
      id: 'conv-1',
      platform: 'MESSENGER',
      accountId: 'acc-1',
      accountDisplayName: 'Page One',
      accountConnected: true,
      storeId: 'store-1',
      storeName: 'Dhaka Store',
      identityName: 'Rahim Uddin',
      identityUsername: null,
      externalUserId: 'psid-1',
      customerId: 'cust-1',
      customerName: 'Rahim Uddin',
      lastMessageAt: '2026-12-20T10:00:00.000Z',
      lastMessagePreview: 'Is my order shipped?',
      unreadCount: 3,
    },
  ];

  it('shows identity, platform, preview and the unread badge, and selects on click', () => {
    const onSelect = vi.fn();
    render(
      <ConversationList
        items={items}
        selectedId={null}
        onSelect={onSelect}
        filters={{ search: '', storeId: '', platform: '', accountId: '', unreadOnly: false }}
        onFiltersChange={vi.fn()}
        stores={[{ id: 'store-1', name: 'Dhaka Store' }]}
        accounts={[{ id: 'acc-1', displayName: 'Page One', platform: 'MESSENGER', storeId: 'store-1' }]}
        loading={false}
      />,
    );
    expect(screen.getByText('Rahim Uddin')).toBeInTheDocument();
    expect(screen.getByText('Is my order shipped?')).toBeInTheDocument();
    expect(screen.getAllByText('Messenger').length).toBeGreaterThan(0);
    // Recognizable platform icon (not just a coloured dot/chip).
    expect(document.querySelector('[data-platform-icon="MESSENGER"]')).not.toBeNull();
    expect(screen.getByText('3')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Rahim Uddin'));
    expect(onSelect).toHaveBeenCalledWith('conv-1');
  });

  it('renders the empty state honestly when nothing was captured', () => {
    render(
      <ConversationList
        items={[]}
        selectedId={null}
        onSelect={vi.fn()}
        filters={{ search: '', storeId: '', platform: '', accountId: '', unreadOnly: false }}
        onFiltersChange={vi.fn()}
        stores={[]}
        accounts={[]}
        loading={false}
      />,
    );
    expect(screen.getByText('No conversations found')).toBeInTheDocument();
  });
});

describe('FocusedChat (contextual mode)', () => {
  it('shows ONLY the selected conversation with a clear back action — no global list', () => {
    render(
      <FocusedChat
        context={context()}
        initialMessages={[message({ text: 'Only this conversation' })]}
        initialHasOlderLocally={false}
        initialSendState={sendState()}
        backHref="/customers/cust-1"
        backLabel="Back to customer"
      />,
    );
    expect(screen.getByText('Only this conversation')).toBeInTheDocument();
    expect(screen.getByText('Back to customer')).toBeInTheDocument();
    // The global conversation list must NOT render in contextual mode.
    expect(screen.queryByLabelText('Search conversations')).not.toBeInTheDocument();
    // Context is reachable (customer link + compact strip).
    expect(screen.getAllByText('Rahim Uddin').length).toBeGreaterThan(0);
  });
});

describe('ConversationContextPanel — Messenger name lookup retry (desktop only)', () => {
  beforeEach(() => {
    retryNameAction.mockClear();
    toastSuccess.mockClear();
    toastError.mockClear();
    toastPlain.mockClear();
    retryNameAction.mockResolvedValue({ ok: true as const, data: { outcome: 'updated' as const, displayName: 'Ayesha Rahman' } });
  });

  it('shows “Retry name lookup” on desktop for a nameless Messenger conversation and calls the action once', async () => {
    render(<ConversationContextPanel context={context({ identityName: null })} />);
    const button = screen.getByRole('button', { name: /Retry name lookup/ });
    fireEvent.click(button);
    await waitFor(() => expect(retryNameAction).toHaveBeenCalledTimes(1));
    expect(retryNameAction.mock.calls[0]![0]).toEqual({ conversationId: 'conv-1' });
    await waitFor(() => expect(toastSuccess).toHaveBeenCalledWith(expect.stringContaining('Ayesha Rahman')));
  });

  it('never renders the retry in the compact (mobile) panel', () => {
    render(<ConversationContextPanel context={context({ identityName: null })} compact />);
    expect(screen.queryByRole('button', { name: /Retry name lookup/ })).not.toBeInTheDocument();
  });

  it('hides the retry when a name already exists, for non-Messenger platforms, and when disconnected', () => {
    const { rerender } = render(<ConversationContextPanel context={context()} />);
    expect(screen.queryByRole('button', { name: /Retry name lookup/ })).not.toBeInTheDocument();
    rerender(<ConversationContextPanel context={context({ identityName: null, platform: 'WHATSAPP' })} />);
    expect(screen.queryByRole('button', { name: /Retry name lookup/ })).not.toBeInTheDocument();
    rerender(<ConversationContextPanel context={context({ identityName: null, platform: 'INSTAGRAM' })} />);
    expect(screen.queryByRole('button', { name: /Retry name lookup/ })).not.toBeInTheDocument();
    rerender(<ConversationContextPanel context={context({ identityName: null, accountConnected: false })} />);
    expect(screen.queryByRole('button', { name: /Retry name lookup/ })).not.toBeInTheDocument();
  });

  it('explains an unavailable lookup instead of failing silently', async () => {
    retryNameAction.mockResolvedValueOnce({
      ok: true as const,
      data: { outcome: 'unavailable' as const, message: 'Meta returned no public profile name for this customer.' },
    });
    render(<ConversationContextPanel context={context({ identityName: null })} />);
    fireEvent.click(screen.getByRole('button', { name: /Retry name lookup/ }));
    expect(await screen.findByText(/Meta returned no public profile name/)).toBeInTheDocument();
  });

  it('shows the server error when the retry is refused', async () => {
    retryNameAction.mockResolvedValueOnce({ ok: false as const, error: 'Reconnect the Facebook Page account before retrying the customer name lookup.' });
    render(<ConversationContextPanel context={context({ identityName: null })} />);
    fireEvent.click(screen.getByRole('button', { name: /Retry name lookup/ }));
    expect(await screen.findByText(/Reconnect the Facebook Page account/)).toBeInTheDocument();
    expect(toastError).toHaveBeenCalled();
  });
});

describe('ChatMessageBubble replies', () => {
  it('offers a Reply action on a normal inbound message and calls back with the message', () => {
    const onReply = vi.fn();
    render(<ChatMessageBubble message={message()} showSender onReply={onReply} />);
    fireEvent.click(screen.getByLabelText(/Reply to/));
    expect(onReply).toHaveBeenCalledTimes(1);
    expect(onReply.mock.calls[0]![0].id).toBe('msg-1');
  });

  it('does not offer Reply for optimistic or provisional messages', () => {
    const onReply = vi.fn();
    const { rerender } = render(
      <ChatMessageBubble message={message({ id: 'local:req-1', externalMessageId: null })} showSender onReply={onReply} />,
    );
    expect(screen.queryByLabelText(/Reply to/)).not.toBeInTheDocument();
    rerender(<ChatMessageBubble message={message({ id: 'msg-9', externalMessageId: 'pending:req-9', status: 'SENDING' })} showSender onReply={onReply} />);
    expect(screen.queryByLabelText(/Reply to/)).not.toBeInTheDocument();
  });

  it('renders the quoted preview above the new text from the stored snapshot', () => {
    render(
      <ChatMessageBubble
        message={message({
          direction: 'OUTBOUND',
          text: 'Yes, it shipped today.',
          sentByName: 'Nadia',
          reply: { messageId: 'msg-1', externalId: 'mid-1', senderName: 'Rahim Uddin', previewText: 'Is my order shipped?', messageType: 'text' },
        })}
        showSender={false}
      />,
    );
    const quote = document.querySelector('[data-chat-reply-quote]');
    expect(quote).not.toBeNull();
    expect(quote?.textContent).toContain('Rahim Uddin');
    expect(quote?.textContent).toContain('Is my order shipped?');
    expect(screen.getByText('Yes, it shipped today.')).toBeInTheDocument();
  });

  it('renders attachment-only quotes from the snapshot without the original row', () => {
    render(
      <ChatMessageBubble
        message={message({
          text: 'Got it, thanks!',
          reply: { messageId: null, externalId: 'mid-photo', senderName: 'Customer', previewText: 'Photo', messageType: 'image' },
        })}
        showSender={false}
      />,
    );
    expect(document.querySelector('[data-chat-reply-quote]')?.textContent).toContain('Photo');
  });
});

describe('ChatHeader identity', () => {
  it('shows a neutral profile placeholder (never initials) when no picture exists', () => {
    render(<ChatHeader title="Zafar Iqbal" subtitle="Shop Page · Dhaka Store" platform="MESSENGER" accountConnected />);
    expect(document.querySelector('[data-chat-avatar-placeholder="true"]')).not.toBeNull();
    expect(screen.queryByText('ZI')).not.toBeInTheDocument();
  });

  it('falls back to the placeholder when the picture URL fails to load', () => {
    render(<ChatHeader title="Zafar Iqbal" subtitle="Shop Page · Dhaka Store" platform="WHATSAPP" accountConnected avatarUrl="https://invalid.example/avatar.jpg" />);
    const img = document.querySelector('img');
    expect(img).not.toBeNull();
    fireEvent.error(img!);
    expect(document.querySelector('[data-chat-avatar-placeholder="true"]')).not.toBeNull();
  });

  it.each([
    ['MESSENGER', 'Messenger'],
    ['INSTAGRAM', 'Instagram'],
    ['WHATSAPP', 'WhatsApp'],
  ] as const)('shows the %s platform icon with its label', (platform, label) => {
    render(<ChatHeader title="Zafar Iqbal" subtitle="Shop Page · Dhaka Store" platform={platform} accountConnected />);
    expect(document.querySelector(`[data-platform-icon="${platform}"]`)).not.toBeNull();
    expect(screen.getByText(label)).toBeInTheDocument();
  });
});
