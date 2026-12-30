import { z } from 'zod';

import { activateProduct, deactivateProduct, getProductDetail } from '@/features/catalogue/server';
import { ValidationError } from '@/lib/errors';

import { ApprovalConflictError } from '../../domain/errors';
import type { ApprovalHandler, ValidatedProposal } from '../../domain/handler';
import { sha256Hex } from '../hash';

/**
 * `product.activate` / `product.deactivate` — the editable product status
 * (ACTIVE <-> INACTIVE) through the existing lifecycle commands.
 *
 * Two action types (not one) because BMS itself gates them on different
 * permissions: activation mirrors `products.restore`, deactivation mirrors
 * `products.archive`. Archiving/restoring are lifecycle operations outside
 * the agent's permitted surface and are never proposed here; archived
 * products cannot be status-proposed at all.
 */

const payloadSchema = z
  .object({
    productId: z.string().trim().min(1),
  })
  .strict();

function parsePayload(raw: unknown): z.infer<typeof payloadSchema> {
  const parsed = payloadSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new ValidationError(
      first ? `Invalid status proposal: ${first.path.join('.') || 'payload'} — ${first.message}` : 'Invalid status proposal.',
    );
  }
  return parsed.data;
}

type ProductDetail = Awaited<ReturnType<typeof getProductDetail>>;

function fingerprintOf(product: ProductDetail): string {
  return sha256Hex({ version: product.version, status: product.status });
}

function conflictError(product: ProductDetail, item: { expectedVersion: number | null }): ApprovalConflictError {
  return new ApprovalConflictError(
    `Product "${product.title}" status changed since this proposal was made (version ${item.expectedVersion ?? '?'} → ${product.version}).`,
  );
}

function makeStatusHandler(
  actionType: 'product.activate' | 'product.deactivate',
  requiredFrom: ProductDetail['status'],
  requiredTo: ProductDetail['status'],
  requiredPermission: 'products.restore' | 'products.archive',
  run: (actor: Parameters<ApprovalHandler['execute']>[0], productId: string, reference: string) => Promise<unknown>,
): ApprovalHandler {
  return {
    actionType,
    feature: 'catalogue',
    targetEntityType: 'Product',
    requiredPermissions: [requiredPermission],

    async validate(actor, rawPayload) {
      const payload = parsePayload(rawPayload);
      const product = await getProductDetail(payload.productId, actor);
      if (product.status !== requiredFrom) {
        throw new ValidationError(
          `Product is ${product.status}; only ${requiredFrom} products can be ${actionType === 'product.activate' ? 'activated' : 'deactivated'} through a proposal.`,
        );
      }
      const proposal: ValidatedProposal = {
        targetEntityId: payload.productId,
        title: product.title,
        payload: { productId: payload.productId },
        snapshot: { status: product.status },
        preview: {
          productId: product.id,
          productTitle: product.title,
          baseSku: product.baseSku,
          productVersion: product.version,
          changes: [
            {
              field: 'status',
              label: 'Product status',
              from: product.status,
              to: requiredTo,
              kind: 'changed',
            },
          ],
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
      return run(actor, payload.productId, item.reference);
    },

    async assertStillCurrent(actor, item) {
      const payload = parsePayload(item.payload);
      const product = await getProductDetail(payload.productId, actor);
      if (fingerprintOf(product) !== item.fingerprint || product.version !== item.expectedVersion) {
        throw conflictError(product, item);
      }
    },
  };
}

export const productActivateHandler = makeStatusHandler(
  'product.activate',
  'INACTIVE',
  'ACTIVE',
  'products.restore',
  (actor, productId) => activateProduct(actor, productId),
);

export const productDeactivateHandler = makeStatusHandler(
  'product.deactivate',
  'ACTIVE',
  'INACTIVE',
  'products.archive',
  (actor, productId, reference) => deactivateProduct(actor, productId, `Approved agent proposal ${reference}`),
);
