import 'server-only';

import { prisma, type Tx } from '@/lib/db';

/**
 * Human-readable document sequences (ORD-000001, PUR-000001, TR-000001,
 * ADJ-000001, RCV-000001, RET-000001, RFD-000001, CUS-000001, SUP-000001,
 * EXC-000001, ISP-000001, ACB-000001).
 *
 * The counter row is locked and incremented inside the caller's transaction, so
 * numbers are unique and never reused even under concurrency. A rolled-back
 * document burns the number — documents are never renumbered.
 */
export type DocumentKind =
  | 'ORDER'
  | 'PURCHASE'
  | 'TRANSFER'
  | 'ADJUSTMENT'
  | 'RECEIPT'
  | 'RETURN'
  | 'REFUND'
  | 'CUSTOMER'
  | 'SUPPLIER'
  | 'EXCHANGE_RETURN'
  | 'PAYMENT_BATCH'
  | 'ACCOUNTING_BATCH';

const PREFIX: Record<DocumentKind, string> = {
  ORDER: 'ORD',
  PURCHASE: 'PUR',
  TRANSFER: 'TR',
  ADJUSTMENT: 'ADJ',
  RECEIPT: 'RCV',
  RETURN: 'RET',
  REFUND: 'RFD',
  CUSTOMER: 'CUS',
  SUPPLIER: 'SUP',
  EXCHANGE_RETURN: 'EXR',
  PAYMENT_BATCH: 'PBT',
  ACCOUNTING_BATCH: 'ACB',
};

export async function nextDocumentNumber(tx: Tx, kind: DocumentKind, width = 6): Promise<string> {
  const prefix = PREFIX[kind];
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("id", "current") VALUES (${prefix}, 0)
    ON CONFLICT ("id") DO NOTHING
  `;
  const rows = await tx.$queryRaw<Array<{ current: number }>>`
    SELECT "current" FROM "DocumentSequence" WHERE "id" = ${prefix} FOR UPDATE
  `;
  const next = (rows[0]?.current ?? 0) + 1;
  await tx.$executeRaw`UPDATE "DocumentSequence" SET "current" = ${next} WHERE "id" = ${prefix}`;
  return `${prefix}-${String(next).padStart(width, '0')}`;
}

/** Formats an existing numeric id with the same prefix convention. */
export function formatDocumentNumber(kind: DocumentKind, value: number, width = 6): string {
  return `${PREFIX[kind]}-${String(value).padStart(width, '0')}`;
}

/**
 * Raises a sequence's counter to at least `atLeast` inside the caller's
 * transaction, so automatically generated numbers can never collide with a
 * manually assigned code in the same series (e.g. an order manually renamed
 * to ORD-000120 must not let the generator later mint ORD-000120 for a new
 * order). Monotonic only: a lower `atLeast` never moves the counter back.
 */
export async function reserveDocumentNumberFloor(tx: Tx, kind: DocumentKind, atLeast: number): Promise<void> {
  const prefix = PREFIX[kind];
  await tx.$executeRaw`
    INSERT INTO "DocumentSequence" ("id", "current") VALUES (${prefix}, ${atLeast})
    ON CONFLICT ("id") DO UPDATE SET "current" = GREATEST("DocumentSequence"."current", EXCLUDED."current")
  `;
}

/** Convenience for scripts and seeds that run outside a transaction. */
export async function nextDocumentNumberStandalone(kind: DocumentKind): Promise<string> {
  return prisma.$transaction((tx) => nextDocumentNumber(tx, kind));
}
