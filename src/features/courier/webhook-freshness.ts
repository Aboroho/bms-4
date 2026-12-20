export type CourierWebhookFreshnessInput = {
  incomingAt: Date | null;
  latestAt: Date | null;
  incomingStatus: string | null;
  latestStatus: string | null;
  currentCourierStatus: string;
  nextCourierStatus: string | null;
};

/**
 * Reject a provider event that is older than the last applied event. Equal-time
 * events with conflicting raw statuses are ambiguous and are also held for
 * review. When a terminal delivered/returned correction has no source timestamp,
 * preserve the current state rather than guessing which report is newer.
 */
export function isCourierWebhookOutOfOrder(input: CourierWebhookFreshnessInput): boolean {
  if (input.incomingAt && input.latestAt) {
    if (input.incomingAt.getTime() < input.latestAt.getTime()) return true;
    if (
      input.incomingAt.getTime() === input.latestAt.getTime()
      && input.incomingStatus
      && input.latestStatus
      && input.incomingStatus !== input.latestStatus
    ) return true;
  }

  return !input.incomingAt
    && ['DELIVERED', 'RETURNED'].includes(input.currentCourierStatus)
    && ['DELIVERED', 'RETURNED'].includes(input.nextCourierStatus ?? '')
    && input.currentCourierStatus !== input.nextCourierStatus;
}
