/**
 * Client-safe contracts for the Meta messaging integration and the
 * communication history shown on customer and order pages.
 *
 * Kept out of the server modules so UI components can import labels and types
 * without dragging a `server-only` module into the browser bundle. Access
 * tokens never appear in any type here — settings payloads only ever carry a
 * masked marker of whether credentials exist.
 */

export type CommunicationPlatformKey = 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';
export type CommunicationAccountStatusKey = 'CONNECTED' | 'ERROR' | 'DISCONNECTED';
export type CommunicationDirectionKey = 'INBOUND' | 'OUTBOUND';

export const PLATFORM_LABELS: Record<CommunicationPlatformKey, string> = {
  MESSENGER: 'Facebook Messenger',
  INSTAGRAM: 'Instagram',
  WHATSAPP: 'WhatsApp',
};

export const PLATFORM_SHORT_LABELS: Record<CommunicationPlatformKey, string> = {
  MESSENGER: 'Messenger',
  INSTAGRAM: 'Instagram',
  WHATSAPP: 'WhatsApp',
};

export const ACCOUNT_STATUS_LABELS: Record<CommunicationAccountStatusKey, string> = {
  CONNECTED: 'Connected',
  ERROR: 'Connection problem',
  DISCONNECTED: 'Disconnected',
};

/** One connected account as the settings page shows it. Never carries tokens. */
export type CommunicationAccountView = {
  id: string;
  storeId: string;
  platform: CommunicationPlatformKey;
  externalAccountId: string;
  displayName: string;
  facebookPageId: string | null;
  instagramAccountId: string | null;
  metaBusinessId: string | null;
  status: CommunicationAccountStatusKey;
  tokenStatus: string | null;
  /** Whether an access token is stored — the token itself never leaves the server. */
  credentialsConfigured: boolean;
  /** Masked representation, e.g. "••••••••abcd", purely indicative. */
  credentialsMask: string | null;
  lastVerifiedAt: string | null;
  lastError: string | null;
  createdAt: string;
};

/** One message as customer/order history shows it. */
export type CommunicationMessageView = {
  id: string;
  direction: CommunicationDirectionKey;
  messageType: string;
  text: string | null;
  sentAt: string;
  attachments: Array<{ id: string; type: string; filename: string | null; url: string | null; mimeType: string | null }>;
};

/** One conversation as customer/order history shows it. */
export type CommunicationConversationView = {
  id: string;
  platform: CommunicationPlatformKey;
  accountName: string;
  accountDisplayName: string;
  storeName: string;
  identityName: string | null;
  identityUsername: string | null;
  externalUserId: string;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  /** Cached/verified inbox URL when available; null renders the unavailable state. */
  inboxUrl: string | null;
  messages: CommunicationMessageView[];
};

/** One identity row for the customer page's link/unlink controls. */
export type CommunicationIdentityView = {
  id: string;
  platform: CommunicationPlatformKey;
  accountName: string;
  storeName: string;
  externalUserId: string;
  displayName: string | null;
  username: string | null;
  customerId: string | null;
  customerName: string | null;
};

/** Outgoing message lifecycle as the chat UI shows it. */
export type CommunicationMessageStatusKey = 'RECEIVED' | 'PENDING' | 'SENDING' | 'SENT' | 'DELIVERED' | 'READ' | 'FAILED';

/** One message in the in-app chat. */
export type ChatMessageView = {
  id: string;
  direction: CommunicationDirectionKey;
  status: CommunicationMessageStatusKey;
  messageType: string;
  text: string | null;
  sentAt: string;
  updatedAt: string;
  sentByName: string | null;
  failureMessage: string | null;
  attachments: Array<{ id: string; type: string; filename: string | null; url: string | null; mimeType: string | null }>;
};

/** One row in the global/contextual conversation list. */
export type InboxConversationItem = {
  id: string;
  platform: CommunicationPlatformKey;
  accountId: string;
  accountDisplayName: string;
  accountConnected: boolean;
  storeId: string;
  storeName: string;
  identityName: string | null;
  identityUsername: string | null;
  externalUserId: string;
  customerId: string | null;
  customerName: string | null;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  unreadCount: number;
};

/** Everything the chat header and context panel show about one conversation. */
export type ConversationContextView = {
  id: string;
  platform: CommunicationPlatformKey;
  accountId: string;
  accountDisplayName: string;
  accountConnected: boolean;
  storeId: string;
  storeName: string;
  identityId: string;
  identityName: string | null;
  identityUsername: string | null;
  externalUserId: string;
  customer: { id: string; name: string; primaryPhone: string | null } | null;
  order: { id: string; code: string; status: string } | null;
  inboxUrl: string | null;
  canManageIdentities: boolean;
  lastInboundAt: string | null;
  syncedAt: string | null;
  hasOlderHistory: boolean;
};

/** The composer's send state, computed server-side for every render/poll. */
export type ChatSendState = {
  canSend: boolean;
  blockedReason: string | null;
  templateRequired: boolean;
  windowExpiresAt: string | null;
  platform: CommunicationPlatformKey;
  accountConnected: boolean;
};

export const MESSAGE_STATUS_LABELS: Record<CommunicationMessageStatusKey, string> = {
  RECEIVED: 'Received',
  PENDING: 'Pending',
  SENDING: 'Sending…',
  SENT: 'Sent',
  DELIVERED: 'Delivered',
  READ: 'Read',
  FAILED: 'Failed',
};
