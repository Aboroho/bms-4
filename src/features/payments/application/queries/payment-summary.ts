import 'server-only';
import { prisma } from '@/lib/db';
import { dec, money } from '@/lib/money';

export async function paymentProviders(): Promise<string[]> {
  const rows = await prisma.courierPayment.groupBy({ by: ['provider'], _count: { _all: true } });
  return rows.map((row) => row.provider).sort();
}

export async function unsettledSummary() {
  const [matched, paid] = await Promise.all([
    prisma.orderPaymentAssociation.aggregate({ where: { isActive: true, isIncluded: true, courierPaymentId: { not: null } }, _sum: { amount: true } }),
    prisma.courierPayment.findMany({ where: { status: 'PAID' }, select: { amount: true, apiTotalReceived: true } }),
  ]);
  return {
    matched: money(dec(matched._sum.amount ?? 0)),
    received: money(paid.reduce((total, payment) => total.plus(payment.apiTotalReceived ?? payment.amount), dec(0))),
  };
}

/** Only stable, non-placeholder courier consignment IDs are eligible for auto-match. */
export function isValidCourierConsignmentId(value: string | null | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim();
  return CONSIGNMENT_ID_PATTERN.test(normalized) && !INVALID_CONSIGNMENT_IDS.has(normalized.toLowerCase());
}

const CONSIGNMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/;

const INVALID_CONSIGNMENT_IDS = new Set(['0', '00', 'null', 'undefined', 'none', 'n/a', 'na', '-']);
