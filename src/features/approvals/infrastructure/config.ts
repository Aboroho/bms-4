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
