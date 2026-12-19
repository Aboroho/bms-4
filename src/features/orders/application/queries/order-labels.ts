import type { OrderLabelType as PrismaOrderLabelType } from '@prisma/client';

export const ORDER_LABEL_TYPES = ['danger', 'attention', 'positive', 'general'] as const;
export type OrderLabelType = (typeof ORDER_LABEL_TYPES)[number];
export type OrderLabelSource = 'MANUAL' | 'SYSTEM';

const TO_PRISMA: Record<OrderLabelType, PrismaOrderLabelType> = {
  danger: 'DANGER',
  attention: 'ATTENTION',
  positive: 'POSITIVE',
  general: 'GENERAL',
};

const FROM_PRISMA: Record<PrismaOrderLabelType, OrderLabelType> = {
  DANGER: 'danger',
  ATTENTION: 'attention',
  POSITIVE: 'positive',
  GENERAL: 'general',
};

export function toPrismaOrderLabelType(type: OrderLabelType): PrismaOrderLabelType {
  return TO_PRISMA[type];
}

export function fromPrismaOrderLabelType(type: PrismaOrderLabelType): OrderLabelType {
  return FROM_PRISMA[type];
}

/** Keep the user-facing wording, but normalize identity for per-order deduplication. */
export function normalizeOrderLabelText(text: string): string {
  return text.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}
