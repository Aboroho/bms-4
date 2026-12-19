import { createHash } from 'node:crypto';

/** Hex sha256 of a UTF-8 string — shared by feed tokens and event ids. */
export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
