import 'server-only';

import type { Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';
import { dec, money } from '@/lib/money';
import { recordOrderCharge } from '@/features/financials/application/commands/order-collections';
import {
  courierPaymentDeliveryChargeSuffix,
  courierWebhookDeliveryChargeKey,
} from '@/features/financials/domain/courier-charge-keys';

/**
 * Courier delivery charge reported inside a webhook.
 *
 * The charge belongs to the order's money records, not to the order's pricing
 * inputs: `Order.deliveryCharge` is what the customer was quoted and is never
 * overwritten here. A provider payment later carries the same fee; when that
 * authoritative reconciliation record is written it supersedes this row (see
 * `supersedeWebhookCourierDeliveryCharge`), so the fee is counted once.
 */

export { courierWebhookDeliveryChargeKey } from '@/features/financials/domain/courier-charge-keys';

export type RecordedWebhookDeliveryCharge = {
  recorded: boolean;
  /** Why nothing was written, for the audit summary. */
  skipped: 'not-reported' | 'non-positive' | 'payment-reconciliation' | null;
  previousAmount: string | null;
  amount: string | null;
};

/**
 * Upserts the courier-reported delivery fee.
 *
 * A payment-reconciliation row for the same consignment always wins: if one
 * exists, the webhook leaves the money records alone instead of creating a
 * second fee that would be counted twice.
 */
export async function recordWebhookCourierDeliveryCharge(
  tx: Tx,
  input: {
    orderId: string;
    provider: string;
    consignmentId: string;
    providerStatus?: string | null;
    reportedAt: Date;
    amount: Prisma.Decimal | string | number | null | undefined;
  },
): Promise<RecordedWebhookDeliveryCharge> {
  if (input.amount === null || input.amount === undefined || input.amount === '') {
    return { recorded: false, skipped: 'not-reported', previousAmount: null, amount: null };
  }
  let amount;
  try {
    amount = money(dec(input.amount));
  } catch {
    return { recorded: false, skipped: 'not-reported', previousAmount: null, amount: null };
  }
  if (!amount.greaterThan(0)) {
    return { recorded: false, skipped: 'non-positive', previousAmount: null, amount: amount.toFixed(2) };
  }
  const sourceKey = courierWebhookDeliveryChargeKey(input.provider, input.consignmentId);
  const reconciliation = await tx.orderCharge.findFirst({
    where: {
      orderId: input.orderId,
      chargeType: 'COURIER_DELIVERY',
      sourceKey: { endsWith: courierPaymentDeliveryChargeSuffix(input.consignmentId), not: sourceKey },
    },
    select: { id: true, amount: true },
  });
  if (reconciliation) {
    return {
      recorded: false,
      skipped: 'payment-reconciliation',
      previousAmount: reconciliation.amount.toFixed(2),
      amount: amount.toFixed(2),
    };
  }
  const existing = await tx.orderCharge.findFirst({
    where: { orderId: input.orderId, chargeType: 'COURIER_DELIVERY', sourceKey },
    select: { id: true, amount: true },
  });
  await recordOrderCharge(tx, {
    orderId: input.orderId,
    amount,
    chargeType: 'COURIER_DELIVERY',
    source: 'COURIER',
    sourceKey,
    externalRef: input.consignmentId,
    chargedAt: input.reportedAt,
    metadata: {
      providerId: input.provider,
      consignmentId: input.consignmentId,
      recordedFrom: 'webhook',
      authoritative: true,
      ...(input.providerStatus ? { providerStatus: input.providerStatus } : {}),
    } satisfies Prisma.InputJsonObject,
  });
  return {
    recorded: true,
    skipped: null,
    previousAmount: existing ? existing.amount.toFixed(2) : null,
    amount: amount.toFixed(2),
  };
}

/**
 * Removes the webhook-reported fee once the authoritative courier-payment
 * reconciliation stores the same consignment's fee, so profit accounting counts
 * the delivery charge exactly once.
 */
export async function supersedeWebhookCourierDeliveryCharge(
  tx: Tx,
  input: { orderId: string; provider: string; consignmentId: string },
): Promise<number> {
  const result = await tx.orderCharge.deleteMany({
    where: {
      orderId: input.orderId,
      chargeType: 'COURIER_DELIVERY',
      sourceKey: courierWebhookDeliveryChargeKey(input.provider, input.consignmentId),
    },
  });
  return result.count;
}
