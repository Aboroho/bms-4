import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CommunicationHistoryList } from '@/features/communications/ui/components/communication-history';
import type { CommunicationConversationView } from '@/features/communications/shared';

afterEach(() => cleanup());

/*
 * The compact communication history: direction-labelled message bubbles,
 * attachment indicators, the Meta inbox link opening in a NEW tab — and the
 * clear unavailable state instead of a broken link when none could be built.
 */

function conversation(overrides: Partial<CommunicationConversationView> = {}): CommunicationConversationView {
  return {
    id: 'conv-1',
    platform: 'MESSENGER',
    accountName: 'Durponia BD',
    accountDisplayName: 'Durponia BD Page',
    storeName: 'Dhaka Store',
    identityName: 'Rahim Uddin',
    identityUsername: null,
    externalUserId: 'psid-101',
    lastMessageAt: '2026-12-20T10:00:00.000Z',
    lastMessagePreview: 'Is my order shipped?',
    inboxUrl: 'https://business.facebook.com/latest/inbox/all?asset_id=1&business_id=2&selected_item_id=61595951237043',
  inboxBusinessIdMissing: false,
    messages: [
      {
        id: 'msg-1',
        direction: 'INBOUND',
        messageType: 'text',
        text: 'Is my order shipped?',
        sentAt: '2026-12-20T09:00:00.000Z',
        attachments: [],
      },
      {
        id: 'msg-2',
        direction: 'OUTBOUND',
        messageType: 'text_with_attachments',
        text: 'Yes — here is the receipt.',
        sentAt: '2026-12-20T09:30:00.000Z',
        attachments: [{ id: 'att-1', type: 'image', filename: 'receipt.jpg', url: 'https://cdn.example/r.jpg', mimeType: 'image/jpeg', sizeBytes: 2048 }],
      },
    ],
    ...overrides,
  };
}

describe('CommunicationHistoryList', () => {
  it('renders empty state when no conversations were captured', () => {
    render(<CommunicationHistoryList conversations={[]} emptyDescription="Nothing captured yet." />);
    expect(screen.getByText('No conversations captured')).toBeInTheDocument();
    expect(screen.getByText('Nothing captured yet.')).toBeInTheDocument();
  });

  it('renders platform, account, identity and direction-labelled messages', () => {
    render(<CommunicationHistoryList conversations={[conversation()]} emptyDescription="empty" />);
    expect(screen.getByText('Messenger')).toBeInTheDocument();
    expect(screen.getByText('Durponia BD Page')).toBeInTheDocument();
    expect(screen.getByText('(Dhaka Store)')).toBeInTheDocument();
    expect(screen.getByText(/Rahim Uddin/)).toBeInTheDocument();
    expect(screen.getByText('psid-101')).toBeInTheDocument();
    expect(screen.getByText('Is my order shipped?')).toBeInTheDocument();
    expect(screen.getByText('Yes — here is the receipt.')).toBeInTheDocument();
    expect(screen.getByText(/Customer ·/)).toBeInTheDocument();
    expect(screen.getByText(/Page ·/)).toBeInTheDocument();
    // Attachments now render as real media (image with its filename as alt).
    expect(screen.getByAltText('receipt.jpg')).toBeInTheDocument();
  });

  it('opens the Meta inbox in a new tab with a safe rel', () => {
    render(<CommunicationHistoryList conversations={[conversation()]} emptyDescription="empty" />);
    const link = screen.getByRole('link', { name: /Open in Meta Inbox/ });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'));
    expect(link).toHaveAttribute('href', expect.stringContaining('selected_item_id=61595951237043'));
  });

  it('shows a clear unavailable state instead of a broken link', () => {
    render(<CommunicationHistoryList conversations={[conversation({ inboxUrl: null })]} emptyDescription="empty" />);
    expect(screen.getByText('Inbox link unavailable')).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Open in Meta Inbox/ })).not.toBeInTheDocument();
  });

  it('falls back to a readable marker for attachment-only messages', () => {
    render(
      <CommunicationHistoryList
        conversations={[
          conversation({
            messages: [
              {
                id: 'msg-3',
                direction: 'INBOUND',
                messageType: 'attachment',
                text: null,
                sentAt: '2026-12-20T11:00:00.000Z',
                attachments: [{ id: 'att-2', type: 'image', filename: null, url: null, mimeType: null, sizeBytes: null }],
              },
            ],
          }),
        ]}
        emptyDescription="empty"
      />,
    );
    expect(screen.getByText('[attachment]')).toBeInTheDocument();
  });
});
