import { z } from 'zod';

import { getProductDetail, updateProductStockPolicy } from '@/features/catalogue/server';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';
import { buildPreviewChanges, classifyChange } from './shared';

/**
 * `product.update_stock_policy` — low-stock alert thresholds (product
 * default + per-variant overrides) through the existing
 * `updateProductStockPolicy` command.
 *
 * Thresholds are alert configuration, not inventory data: this handler
 * never touches quantities, balances, or movements. A null threshold
 * clears the override/default back to inheritance, mirroring the command.
 */

const thresholdSchema = z.number().int().min(0).max(100_000).nullable();

const payloadSchema = z
  .object({
    productId: z.string().trim().min(1),
    lowStockThreshold: thresholdSchema.optional(),
    variantThresholds: z
      .array(
        z
          .object({
            variantId: z.string().trim().min(1),
            lowStockThreshold: thresholdSchema,
          })
          .strict(),
      )
      .max(200)
      .optional(),
  })
  .strict()
  .refine((value) => value.lowStockThreshold !== undefined || (value.variantThresholds?.length ?? 0) > 0, {
    message: 'Propose a product threshold and/or at least one variant threshold.',
  });

function parsePayload(raw: unknown): z.infer<typeof payloadSchema> {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      first ? `Invalid stock-policy proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid stock-policy proposal.',
    );
  }
  return parsed.data;
}

type ProductDetail = Awaited<ReturnType<typeof getProductDetail>>;

function currentThresholds(product: ProductDetail): Record<string, unknown> {
  const thresholds: Record<string, number | null> = {};
  for (const variant of product.variants) thresholds[variant.id] = variant.lowStockThreshold ?? null;
  return thresholds;
}

function fingerprintOf(product: ProductDetail): string {
  return sha256Hex({
    version: product.version,
    lowStockThreshold: product.lowStockThreshold ?? null,
    variantThresholds: currentThresholds(product),
  });
}

function conflictError(product: ProductDetail, item: { expectedVersion: number | null }): ApprovalConflictError {
  return new ApprovalConflictError(
    `Product "${product.title}" stock policy changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
  );
}

export const productStockPolicyHandler: ApprovalHandler = {
  actionType: 'product.update_stock_policy',
  feature: 'catalogue',
  targetEntityType: 'Product',
  requiredPermissions: ['products.stock_policy.manage'],

  async validate(actor, rawPayload) {
    const payload = parsePayload(rawPayload);
    const product = await getProductDetail(payload.productId, actor);

    const variantById = new Map(product.variants.map((variant) => [variant.id, variant]));
    for (const entry of payload.variantThresholds ?? []) {
      if (!variantById.has(entry.variantId)) {
        throw new ValidationError(`Variant ${entry.variantId} is not part of this product.`);
      }
    }

    const current = currentThresholds(product);
    const snapshot: Record<string, unknown> = {};
    const changes = [];

    if (payload.lowStockThreshold !== undefined) {
      snapshot.lowStockThreshold = product.lowStockThreshold ?? null;
      changes.push(
        ...buildPreviewChanges(
          { lowStockThreshold: product.lowStockThreshold ?? null },
          { lowStockThreshold: payload.lowStockThreshold },
          ['lowStockThreshold'],
          { lowStockThreshold: 'Low-stock threshold' },
        ),
      );
    }
    for (const entry of payload.variantThresholds ?? []) {
      const variant = variantById.get(entry.variantId)!;
      snapshot[`variant:${entry.variantId}`] = current[entry.variantId] ?? null;
      changes.push({
        field: `variant:${entry.variantId}:lowStockThreshold`,
        label: `Variant ${variant.sku} low-stock threshold`,
        from: current[entry.variantId] ?? null,
        to: entry.lowStockThreshold,
        kind: classifyChange(current[entry.variantId] ?? null, entry.lowStockThreshold),
      });
    }

    const proposal: ValidatedProposal = {
      targetEntityId: payload.productId,
      title: product.title,
      payload: payload as Record<string, unknown>,
      snapshot,
      preview: {
        productId: product.id,
        productTitle: product.title,
        baseSku: product.baseSku,
        productVersion: product.version,
        changes,
      },
      expectedVersion: product.version,
      fingerprint: fingerprintOf(product),
    };
    return proposal;
  },

  async execute(actor, item) {
    const payload = parsePayload(item.payload);
    const product = await getProductDetail(payload.productId, actor);
    if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
      throw conflictError(product, item);
    }
    // Explicit safe input: thresholds only.
    return updateProductStockPolicy(actor, {
      productId: payload.productId,
      ...(payload.lowStockThreshold !== undefined ? { lowStockThreshold: payload.lowStockThreshold } : {}),
      ...(payload.variantThresholds && payload.variantThresholds.length > 0
        ? { variantThresholds: payload.variantThresholds.map((entry) => ({ variantId: entry.variantId, lowStockThreshold: entry.lowStockThreshold })) }
        : {}),
      reason: `Approved agent proposal ${item.reference}`,
    });
  },

  async assertStillCurrent(actor, item) {
    const payload = parsePayload(item.payload);
    const product = await getProductDetail(payload.productId, actor);
    if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
      throw conflictError(product, item);
    }
  },
};
