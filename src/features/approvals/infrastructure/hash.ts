import { createHash } from 'node:crypto';

import { stableStringify } from '../domain/canonical';

/** SHA-256 hex digest of the canonical string form of a JSON-safe value. */
export function sha256Hex(value: unknown): string {
  return createHash('sha256').update(stableStringify(value), 'utf8').digest('hex');
}
