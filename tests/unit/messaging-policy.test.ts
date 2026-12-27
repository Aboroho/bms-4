import { describe, expect, it } from 'vitest';
import { describeWindowRemaining, evaluateSendPolicy } from '@/features/communications/domain/messaging-policy';

/*
 * Platform messaging rules — pure policy, enforced server-side before every
 * send: Messenger/Instagram 24h reply windows, WhatsApp's 24h customer
 * service window and the approved-template requirement outside it.
 */

const NOW = new Date('2026-12-20T12:00:00Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

describe('Messenger / Instagram 24-hour reply window', () => {
  it('allows a reply within 24 hours of the customer message', () => {
    for (const platform of ['MESSENGER', 'INSTAGRAM'] as const) {
      const decision = evaluateSendPolicy({ platform, lastInboundAt: hoursAgo(23), now: NOW });
      expect(decision.allowed).toBe(true);
      if (decision.allowed) {
        expect(decision.windowExpiresAt?.toISOString()).toBe(new Date(hoursAgo(23).getTime() + 24 * 3600000).toISOString());
      }
    }
  });

  it('blocks outside the window with an understandable reason — no bypass tags offered', () => {
    const decision = evaluateSendPolicy({ platform: 'MESSENGER', lastInboundAt: hoursAgo(25), now: NOW });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('24');
      expect(decision.reason).toContain('no bypass tag');
      expect(decision.templateRequired).toBe(false);
    }
  });

  it('blocks when no customer message was ever captured', () => {
    const decision = evaluateSendPolicy({ platform: 'INSTAGRAM', lastInboundAt: null, now: NOW });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.reason).toContain('no customer message has been captured');
      expect(decision.templateRequired).toBe(false);
    }
    const messenger = evaluateSendPolicy({ platform: 'MESSENGER', lastInboundAt: null, now: NOW });
    expect(messenger.allowed).toBe(false);
    if (!messenger.allowed) expect(messenger.templateRequired).toBe(false);
  });
});

describe('WhatsApp 24-hour customer service window', () => {
  it('allows free text inside the window', () => {
    const decision = evaluateSendPolicy({ platform: 'WHATSAPP', lastInboundAt: hoursAgo(5), now: NOW });
    expect(decision.allowed).toBe(true);
  });

  it('outside the window requires an approved template instead of free text', () => {
    const decision = evaluateSendPolicy({ platform: 'WHATSAPP', lastInboundAt: hoursAgo(30), now: NOW });
    expect(decision.allowed).toBe(false);
    if (!decision.allowed) {
      expect(decision.templateRequired).toBe(true);
      expect(decision.reason).toContain('approved template');
    }
  });

  it('with NO customer message captured yet, an approved template may START the conversation (free text still blocked)', () => {
    // Regression: the null-inbound branch used to hard-block every platform,
    // which made WhatsApp templates impossible before the first inbound —
    // yet templates are precisely how a WhatsApp conversation may begin.
    const decision = evaluateSendPolicy({ platform: 'WHATSAPP', lastInboundAt: null, now: NOW });
    expect(decision.allowed).toBe(false); // free text is NOT allowed
    if (!decision.allowed) {
      expect(decision.templateRequired).toBe(true); // ...but a template is
      expect(decision.reason).toContain('approved template');
      expect(decision.windowExpiresAt).toBeNull();
    }
  });
});

describe('window banner helper', () => {
  it('describes the remaining window in hours or minutes, and null when closed', () => {
    expect(describeWindowRemaining(new Date(NOW.getTime() + 3 * 3600000), NOW)).toBe('3h left to reply');
    expect(describeWindowRemaining(new Date(NOW.getTime() + 20 * 60000), NOW)).toBe('20m left to reply');
    expect(describeWindowRemaining(new Date(NOW.getTime() - 1000), NOW)).toBeNull();
    expect(describeWindowRemaining(null, NOW)).toBeNull();
  });
});
