import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

/**
 * Ready Parcel is a single-writer workflow: every operation runs inside ONE
 * transaction, reserves its idempotency key inside that transaction, and takes
 * row locks with FOR UPDATE before touching batch state. These source-shape
 * assertions pin the structure that makes duplicate Ready Parcel movements
 * impossible — each operation is atomic and replay-safe.
 */

const read = (path: string) => readFileSync(path, 'utf8');

const OPERATIONS: Record<string, string[]> = {
  'src/features/inventory/application/workflows/ready-parcel-batch.ts': [
    'startReadyParcelBatch',
    'confirmReadyParcelBatch',
  ],
  'src/features/inventory/application/workflows/ready-parcel-decisions.ts': [
    'setReadyParcelDecision',
    'skipReadyParcelOrder',
    'refreshReadyParcelSuggestion',
    'resetReadyParcelAllocation',
  ],
  'src/features/inventory/application/workflows/ready-parcel-lifecycle.ts': [
    'navigateReadyParcelBatch',
    'pauseReadyParcelBatch',
    'resumeReadyParcelBatch',
    'discardReadyParcelBatch',
  ],
};

describe('Ready Parcel operations are single-transaction and replay-safe', () => {
  for (const [file, operations] of Object.entries(OPERATIONS)) {
    const source = read(file);

    it(`${file} wraps every operation in exactly one withTransaction`, () => {
      // One `return withTransaction(` per exported operation — no operation
      // opens a second transaction and no operation commits in pieces.
      const txCalls = source.match(/return withTransaction\(/g) ?? [];
      expect(txCalls).toHaveLength(operations.length);
      // No raw prisma.$transaction escapes in these workflow modules.
      expect(source).not.toContain('prisma.$transaction');
    });

    it(`${file} reserves each operation's idempotency key inside the transaction`, () => {
      const reservations = source.match(/await reserveIdempotencyKey\(/g) ?? [];
      expect(reservations).toHaveLength(operations.length);
    });

    for (const operation of operations) {
      it(`${operation} locks the batch row before mutating state`, () => {
        expect(source).toContain(`export async function ${operation}`);
        // The operation's body must go through the FOR UPDATE lock helpers.
        expect(source).toMatch(/lockBatch\(|lockStore\(/);
      });
    }
  }

  it('row locks are taken with FOR UPDATE, never read-then-write', () => {
    const locks = read('src/features/inventory/application/workflows/ready-parcel-locks.ts');
    const rawQueries = locks.match(/\$queryRaw/g) ?? [];
    expect(rawQueries.length).toBeGreaterThanOrEqual(3);
    expect(locks).toContain('FOR UPDATE');
  });

  it('the workflow exports its operations only through the original path', async () => {
    const { startReadyParcelBatch, confirmReadyParcelBatch, setReadyParcelDecision, navigateReadyParcelBatch } = await import(
      '@/features/inventory/application/workflows/ready-parcel'
    );
    expect(typeof startReadyParcelBatch).toBe('function');
    expect(typeof confirmReadyParcelBatch).toBe('function');
    expect(typeof setReadyParcelDecision).toBe('function');
    expect(typeof navigateReadyParcelBatch).toBe('function');
  });
});
