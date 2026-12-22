import type { WebhookAuthentication } from '@prisma/client';
import { can } from '@/lib/auth/authorize';

/**
 * Result contract shared by the webhook entry point, the stored-event processor
 * and the HTTP receiver. Keeping it separate lets the receiver persist an audit
 * row without importing the processing workflow back into itself.
 */
export type CourierWebhookOutcome = 'PROCESSED' | 'DUPLICATE' | 'UNMATCHED' | 'CONFLICT' | 'REJECTED' | 'FAILED';

export type CourierWebhookEventFacts = {
  providerEventId: string;
  eventType: string;
  rawStatus: string | null;
  consignmentId: string | null;
  invoice: string | null;
};

/**
 * Structured before/after facts for the audit row. Only what actually changed is
 * stored, so the settings list can say "nothing changed" truthfully.
 */
export type CourierWebhookChangeSummary = {
  orderCode?: string | null;
  courierStatus?: { from: string; to: string | null } | null;
  rawStatus?: string | null;
  normalizedStatus?: string | null;
  trackingMessage?: string | null;
  deliveryCharge?: { from: string | null; to: string | null; recorded: boolean } | null;
  courierSyncStatus?: string | null;
  attentionNeeded?: boolean;
  matching?: { matchedBy: 'consignmentId'; consignmentId: string; note?: string | null } | null;
  note?: string | null;
};

export type CourierWebhookResult = {
  accepted: boolean;
  duplicate: boolean;
  reason: string | null;
  statusCode: number;
  outcome: CourierWebhookOutcome;
  authentication: WebhookAuthentication;
  errorCode: string | null;
  /** Stored CourierEvent id, when one was identified. */
  eventId: string | null;
  event: CourierWebhookEventFacts | null;
  orderId: string | null;
  changes: CourierWebhookChangeSummary | null;
};

export function rejectedCourierWebhookResult(input: {
  reason: string;
  statusCode: number;
  errorCode: string;
  authentication?: WebhookAuthentication;
  outcome?: CourierWebhookOutcome;
  event?: CourierWebhookEventFacts | null;
  eventId?: string | null;
  orderId?: string | null;
  duplicate?: boolean;
  changes?: CourierWebhookChangeSummary | null;
}): CourierWebhookResult {
  return {
    accepted: false,
    duplicate: input.duplicate ?? false,
    reason: input.reason,
    statusCode: input.statusCode,
    outcome: input.outcome ?? 'REJECTED',
    authentication: input.authentication ?? 'NOT_CHECKED',
    errorCode: input.errorCode,
    eventId: input.eventId ?? null,
    event: input.event ?? null,
    orderId: input.orderId ?? null,
    changes: input.changes ?? null,
  };
}

/** Events that were stored but not applied because no parcel could be matched. */
export function isUnmatchedWebhookResult(value: string | null): boolean {
  return Boolean(value?.startsWith('Unmatched:'));
}

/** Stored-but-mismatched identifiers: retryable once staff fix the consignment. */
export function isMismatchedWebhookResult(value: string | null): boolean {
  return Boolean(value?.startsWith('Mismatch:'));
}

/** Any stored state staff can resolve and then replay. */
export function isRetryableWebhookResult(value: string | null): boolean {
  return isUnmatchedWebhookResult(value) || isMismatchedWebhookResult(value);
}
