/**
 * Approval engine configuration from the deployment environment.
 *
 * `BMS_APPROVAL_TTL_HOURS` — how long a pending request stays decidable
 * (default 72, clamped to 1..720). Expiry is a safety bound, not a workflow
 * step: approvers normally act within hours, and stale proposals must never
 * execute against a catalogue that has moved on.
 */
export function approvalTtlMs(env: Record<string, string | undefined> = process.env): number {
  const raw = Number.parseInt(env.BMS_APPROVAL_TTL_HOURS ?? '', 10);
  const hours = Number.isFinite(raw) && raw > 0 ? Math.min(raw, 720) : 72;
  return Math.max(hours, 1) * 60 * 60 * 1000;
}

/** Maximum items in one approval request (batch bound). */
export const MAX_APPROVAL_ITEMS = 50;

/**
 * Execution-attempt lease for crash recovery. Claiming an item stamps a
 * random attempt token plus this lease; only the token holder may finalize
 * the attempt, and an expired lease makes the attempt reclaimable by the
 * recovery flow (see application/apply.ts). The lease must comfortably
 * exceed the slowest legitimate execution (sequential external-image
 * imports before the catalogue command opens its transaction).
 */
export const EXECUTION_LEASE_MS = 10 * 60 * 1000;

/** Maximum execution attempts before an interrupted item needs a human. */
export const MAX_EXECUTION_ATTEMPTS = 3;
