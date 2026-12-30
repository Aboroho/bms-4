/**
 * Canonical JSON + proposal hashing inputs. The proposal hash binds the
 * exact payload, the captured snapshot, and the expected version/fingerprint
 * so an approval always refers to one precise proposal — any tampering with
 * the stored row is detectable by recomputation.
 */

/** Deterministic JSON: object keys sorted recursively, array order kept. */
export function stableStringify(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (Array.isArray(value)) return `[${value.map((entry) => stableStringify(entry)).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).filter((key) => record[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export type CanonicalProposalInput = {
  actionType: string;
  targetEntityType: string;
  targetEntityId: string;
  payload: unknown;
  snapshot: unknown;
  expectedVersion: number | null;
  fingerprint: string | null;
};

/** The exact object whose hash is stored on the item at creation time. */
export function canonicalProposal(input: CanonicalProposalInput): Record<string, unknown> {
  return {
    actionType: input.actionType,
    targetEntityType: input.targetEntityType,
    targetEntityId: input.targetEntityId,
    payload: input.payload ?? null,
    snapshot: input.snapshot ?? null,
    expectedVersion: input.expectedVersion,
    fingerprint: input.fingerprint,
  };
}
