/**
 * Platform messaging rules for outgoing messages — pure policy, enforced
 * server-side before every send. Nothing here is bypassed by the client.
 *
 * - Messenger (Standard Messaging) and Instagram Messaging only allow a Page
 *   to reply within 24 hours of the customer's last message. This integration
 *   deliberately offers NO message tags (no HUMAN_AGENT, no ACCOUNT_UPDATE):
 *   outside the window the send is blocked with an understandable reason.
 * - WhatsApp Cloud API's customer service window is also 24 hours from the
 *   customer's last message. Outside it, free-form text is not allowed — only
 *   an APPROVED TEMPLATE message may be sent, so the policy reports that a
 *   template is required instead of silently failing at the API.
 *
 * All windows are computed from `lastInboundAt` on the conversation (updated
 * by the webhook pipeline whenever the customer writes).
 */

export type MessagingPlatformKey = 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP';

export const MESSAGING_WINDOW_HOURS = 24;
const WINDOW_MS = MESSAGING_WINDOW_HOURS * 60 * 60 * 1000;

export type SendPolicyDecision =
  | {
      allowed: true;
      /** When the current window closes (null when unknown/no window applies). */
      windowExpiresAt: Date | null;
      /** WhatsApp: free text is allowed, no template needed. */
      templateRequired: false;
    }
  | {
      allowed: false;
      /** Understandable, staff-facing explanation of the blocked send. */
      reason: string;
      /** WhatsApp outside the 24h window: an approved template is required. */
      templateRequired: boolean;
      windowExpiresAt: Date | null;
    };

const PLATFORM_NAMES: Record<MessagingPlatformKey, string> = {
  MESSENGER: 'Messenger',
  INSTAGRAM: 'Instagram',
  WHATSAPP: 'WhatsApp',
};

/**
 * Decides whether a free-text message may be sent on this conversation now.
 *
 * `lastInboundAt` is the customer's last message time for this conversation.
 */
export function evaluateSendPolicy(params: {
  platform: MessagingPlatformKey;
  lastInboundAt: Date | null;
  now?: Date;
}): SendPolicyDecision {
  const now = params.now ?? new Date();
  const { platform, lastInboundAt } = params;

  if (!lastInboundAt) {
    /*
     * No customer message captured yet. Messenger/Instagram Page messaging
     * cannot start a conversation out of the blue — blocked outright.
     * WhatsApp is different: outside any 24-hour window (including "no
     * window ever opened") free text is refused, but an APPROVED TEMPLATE
     * message is exactly how a business may start the conversation, so the
     * policy reports templateRequired instead of a hard block. The server
     * send path and the composer both rely on this flag, and free text stays
     * blocked.
     */
    if (platform === 'WHATSAPP') {
      return {
        allowed: false,
        reason: `No customer message has been captured in this WhatsApp conversation yet, so there is no open 24-hour window. WhatsApp requires an approved template message to start the conversation — free text is only allowed within ${MESSAGING_WINDOW_HOURS} hours of the customer's last message.`,
        templateRequired: true,
        windowExpiresAt: null,
      };
    }
    return {
      allowed: false,
      reason: `${PLATFORM_NAMES[platform]} only allows replying within ${MESSAGING_WINDOW_HOURS} hours of the customer's last message — and no customer message has been captured in this conversation yet. Wait for the customer to write first, or reply from Meta Business Suite.`,
      templateRequired: false,
      windowExpiresAt: null,
    };
  }

  const windowExpiresAt = new Date(lastInboundAt.getTime() + WINDOW_MS);
  const insideWindow = now.getTime() <= windowExpiresAt.getTime();
  if (insideWindow) {
    return { allowed: true, windowExpiresAt, templateRequired: false };
  }

  if (platform === 'WHATSAPP') {
    return {
      allowed: false,
      reason: `The WhatsApp 24-hour customer service window has closed (the customer last wrote more than ${MESSAGING_WINDOW_HOURS} hours ago). WhatsApp only delivers an approved template message until the customer replies again.`,
      templateRequired: true,
      windowExpiresAt,
    };
  }

  return {
    allowed: false,
    reason: `The ${PLATFORM_NAMES[platform]} ${MESSAGING_WINDOW_HOURS}-hour reply window has closed (the customer last wrote more than ${MESSAGING_WINDOW_HOURS} hours ago). Meta does not allow a Page message outside this window and no bypass tag is offered — wait for the customer's next message, or reach them another way.`,
    templateRequired: false,
    windowExpiresAt,
  };
}

/** Human-readable remaining window for the composer banner (null when closed/unknown). */
export function describeWindowRemaining(windowExpiresAt: Date | null, now: Date = new Date()): string | null {
  if (!windowExpiresAt) return null;
  const remainingMs = windowExpiresAt.getTime() - now.getTime();
  if (remainingMs <= 0) return null;
  const hours = Math.floor(remainingMs / (60 * 60 * 1000));
  if (hours >= 1) return `${hours}h left to reply`;
  const minutes = Math.max(1, Math.floor(remainingMs / (60 * 1000)));
  return `${minutes}m left to reply`;
}
