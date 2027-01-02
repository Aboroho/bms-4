/**
 * The canonical order sequence — ONE documented rule every workflow shares.
 *
 *   Order.createdAt ASC → Order.orderDate ASC → Order.id ASC
 *
 * Older-created orders come first; when creation timestamps are equal the
 * earlier business order date comes first; when both dates are equal the
 * order id is the final deterministic tie-breaker. Whether an operation
 * processes one order, a selected group, or the whole eligible queue, THIS
 * sequence decides the processing, booking, printing, and packaging order —
 * never the checkbox order, the current page's row order, the order in which
 * concurrent requests finish, or a generated candidate id.
 *
 * Consumers:
 *   - Courier booking (selected + send-all): candidate snapshots persist this
 *     sequence explicitly (`BulkOperationCandidate.sequence`) and processing
 *     claims by it; the provider-grouped bulk calls keep the relative order.
 *   - Courier-label printing (selected bulk + print-all): the server resolves
 *     the print sequence, and the print-all sweep paginates with a cursor
 *     over exactly these three fields.
 *   - Ready Parcel: batch entries are numbered in this sequence.
 *
 * Pure and client-safe: no server-only imports, no Prisma client import —
 * the `orderBy` shapes here are plain data Prisma accepts; the Prisma
 * reference below is a type-only import.
 */

import type { Prisma } from '@prisma/client';

/** The canonical `orderBy` for Prisma queries over the Order model. */
export const ORDER_SEQUENCE_ORDER_BY = [{ createdAt: 'asc' }, { orderDate: 'asc' }, { id: 'asc' }] as const satisfies Prisma.OrderOrderByWithRelationInput[];

/** Any record carrying the three ordering fields (Date objects or ISO strings). */
export type OrderSequenceKey = {
  createdAt: Date | string;
  orderDate: Date | string;
  id: string;
};

const epochOf = (value: Date | string): number =>
  value instanceof Date ? value.getTime() : new Date(value).getTime();

/**
 * The canonical comparison for in-memory records. Mirrors the database
 * `ORDER BY` exactly: timestamps compare by epoch, the id compares by plain
 * UTF-16 code units — the same byte-wise ordering PostgreSQL applies to the
 * ASCII ids the schema generates (cuid/uuid, no locale-sensitive characters).
 */
export function compareOrderSequence<T extends OrderSequenceKey>(a: T, b: T): number {
  const created = epochOf(a.createdAt) - epochOf(b.createdAt);
  if (created !== 0) return created;
  const dated = epochOf(a.orderDate) - epochOf(b.orderDate);
  if (dated !== 0) return dated;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/** Sorts a copy of `records` into the canonical sequence (never mutates). */
export function sortInOrderSequence<T extends OrderSequenceKey>(records: readonly T[]): T[] {
  return [...records].sort(compareOrderSequence);
}

/**
 * Raw-SQL `ORDER BY` matching the canonical sequence. `alias` prefixes every
 * column (e.g. `orderSequenceSqlOrderBy('o')` → `o."createdAt" ASC, …`) for
 * queries joining Order under an alias.
 */
export function orderSequenceSqlOrderBy(alias?: string): string {
  const column = (name: string) => (alias ? `${alias}."${name}"` : `"${name}"`);
  return `${column('createdAt')} ASC, ${column('orderDate')} ASC, ${column('id')} ASC`;
}

/** A position in the canonical sequence, carried by keyset pagination. */
export type OrderSequenceCursor = { createdAt: string; orderDate: string; id: string };

/**
 * The lexicographic keyset condition for "strictly after `cursor`" in the
 * canonical sequence:
 *
 *   createdAt > c  OR  (createdAt = c AND orderDate > o)
 *                  OR  (createdAt = c AND orderDate = o AND id > i)
 *
 * Because every branch is strict and the three fields together are unique
 * (the id is unique), pages never repeat or skip rows — including rows whose
 * createdAt and orderDate are identical.
 */
export function orderSequenceCursorWhere(cursor: { createdAt: Date; orderDate: Date; id: string }): Prisma.OrderWhereInput {
  return {
    OR: [
      { createdAt: { gt: cursor.createdAt } },
      { createdAt: { equals: cursor.createdAt }, orderDate: { gt: cursor.orderDate } },
      { createdAt: { equals: cursor.createdAt }, orderDate: { equals: cursor.orderDate }, id: { gt: cursor.id } },
    ],
  } satisfies Prisma.OrderWhereInput;
}
