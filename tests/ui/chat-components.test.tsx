import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChatMessageList } from '@/features/communications/ui/components/chat/chat-message-list';
import { ChatComposer } from '@/features/communications/ui/components/chat/chat-composer';
import { ConversationList } from '@/features/communications/ui/components/inbox/conversation-list';
import { FocusedChat } from '@/features/communications/ui/components/chat/focused-chat';
import type { ChatMessageView, ChatSendState, ConversationContextView, InboxConversationItem } from '@/features/communications/shared';

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/features/communications/server/actions', () => ({
  sendConversationMessageAction: vi.fn(),
  retryConversationMessageAction: vi.fn(),
  syncConversationHistoryAction: vi.fn(),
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
  return { canSend: true, blockedReason: null, templateRequired: false, windowExpiresAt: null, platform: 'MESSENGER', accountConnected: true, ...overrides };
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
          message({ id: 'msg-3', direction: 'OUTBOUND', status: 'FAILED', text: 'Broken', failureMessage: 'Outside the 24-hour reply window' }),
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
    expect(screen.getByText('Outside the 24-hour reply window')).toBeInTheDocument();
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
        sendState={sendState({ canSend: false, blockedReason: 'The Messenger 24-hour reply window has closed.' })}
        sending={false}
        onSend={vi.fn()}
      />,
    );
    expect(screen.getByText('The Messenger 24-hour reply window has closed.')).toBeInTheDocument();
    expect(screen.getByLabelText('Send message')).toBeDisabled();
  });

  it('offers the approved-template form for WhatsApp outside the service window', () => {
    const onSend = vi.fn();
    render(
      <ChatComposer
        sendState={sendState({ canSend: true, templateRequired: true, blockedReason: 'Outside the window', platform: 'WHATSAPP' })}
        sending={false}
        onSend={onSend}
      />,
    );
    fireEvent.change(screen.getByLabelText('WhatsApp approved template name'), { target: { value: 'order_update' } });
    fireEvent.click(screen.getByText('Send template'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ template: { name: 'order_update', language: 'en' }, text: null });
  });

  it('offers the template form (never free text) when no customer message was captured yet — with an explanation', () => {
    // WhatsApp with windowExpiresAt=null = no inbound ever: the server policy
    // requires an approved template to START the conversation. The composer
    // must expose that form (not a blocked textarea) and say why.
    const onSend = vi.fn();
    render(
      <ChatComposer
        sendState={sendState({
          canSend: true,
          templateRequired: true,
          blockedReason: 'No customer message has been captured in this WhatsApp conversation yet',
          platform: 'WHATSAPP',
          windowExpiresAt: null,
        })}
        sending={false}
        onSend={onSend}
      />,
    );
    expect(screen.getByText(/No customer message has been captured in this conversation yet/)).toBeInTheDocument();
    expect(screen.queryByLabelText('Message')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('WhatsApp approved template name'), { target: { value: 'hello_world' } });
    fireEvent.click(screen.getByText('Send template'));
    expect(onSend.mock.calls[0]![0]).toMatchObject({ template: { name: 'hello_world', language: 'en' }, text: null });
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
