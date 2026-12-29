import { randomBytes } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { canGlobal } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { ForbiddenError, ValidationError } from '@/lib/errors';

import { canonicalProposal } from '../domain/canonical';
import { ApprovalDomainError } from '../domain/errors';
import type { ValidatedProposal } from '../domain/handler';
import { requireApprovalHandler } from '../infrastructure/handler-registry';
import { MAX_APPROVAL_ITEMS, approvalTtlMs } from '../infrastructure/config';
import { sha256Hex } from '../infrastructure/hash';
import { recordApprovalEvent } from './audit';
import { toRequestView, type ApprovalRequestView } from './queries';
import { actorLabel, loadApprovalItems, loadApprovalRequest } from './request-store';

/**
 * Proposal creation. Validates every item through its registered handler
 * (which checks target existence, field allowlists, and captures the
 * snapshot/version/fingerprint), hashes the canonical proposal, and
 * persists request + items + REQUEST_CREATED event atomically. Creating a
 * proposal never mutates the target business data. Proposals are immutable
 * afterwards — changing one means cancelling it and creating a new one.
 */

export type ApprovalSource = 'AGENT' | 'APPLICATION' | 'API' | 'SYSTEM';

export type CreateApprovalRequestInput = {
  actionType: string;
  source: ApprovalSource;
  /** Raw payloads, one per item; validated by the action's handler. */
  items: unknown[];
  idempotencyKey?: string | null;
  ttlMs?: number;
  correlationId?: string | null;
  metadata?: Record<string, unknown> | null;
};

function newReference(now = new Date()): string {
  const day = now.toISOString().slice(0, 10).replace(/-/g, '');
  const rand = randomBytes(5).toString('base64url').replace(/[^a-z0-9]/gi, '').toUpperCase().slice(0, 6).padEnd(6, 'X');
  return `APR-${day}-${rand}`;
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

export async function createApprovalRequest(
  actor: SessionUser,
  input: CreateApprovalRequestInput,
): Promise<ApprovalRequestView> {
  const handler = requireApprovalHandler(input.actionType);
  for (const key of handler.requiredPermissions) {
    if (!canGlobal(actor, key)) {
      throw new ForbiddenError(`This actor cannot propose "${input.actionType}" (requires ${key}).`);
    }
  }
  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new ValidationError('An approval request needs at least one proposed item.');
  }
  if (input.items.length > MAX_APPROVAL_ITEMS) {
    throw new ValidationError(`An approval request may contain at most ${MAX_APPROVAL_ITEMS} items.`);
  }

  // Idempotent creation: the same key returns the existing request instead
  // of minting a duplicate proposal.
  if (input.idempotencyKey) {
    const existing = await prisma.approvalRequest.findUnique({
      where: { idempotencyKey: input.idempotencyKey },
    });
    if (existing) {
      if (existing.requestedById !== actor.id) {
        throw new ApprovalDomainError('This idempotency key was already used by another actor.', 'VALIDATION_ERROR');
      }
      const items = await loadApprovalItems(prisma, existing.id);
      return toRequestView(actor, existing, items);
    }
  }

  // Validate everything before persisting anything: a bad item fails the
  // whole proposal and leaves no partial request behind.
  const validated: ValidatedProposal[] = [];
  for (const raw of input.items) {
    validated.push(await handler.validate(actor, raw));
  }

  const expiresAt = new Date(Date.now() + (input.ttlMs ?? approvalTtlMs()));
  const actorType = input.source === 'AGENT' ? 'AGENT' : 'USER';

  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      const created = await prisma.$transaction(async (tx) => {
        const request = await tx.approvalRequest.create({
          data: {
            reference: newReference(),
            feature: handler.feature,
            actionType: handler.actionType,
            source: input.source,
            requestedById: actor.id,
            requestedByLabel: actorLabel(actor),
            idempotencyKey: input.idempotencyKey ?? null,
            expiresAt,
            metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
          },
        });
        for (const proposal of validated) {
          await tx.approvalItem.create({
            data: {
              requestId: request.id,
              targetEntityType: handler.targetEntityType,
              targetEntityId: proposal.targetEntityId,
              actionType: handler.actionType,
              title: proposal.title ?? null,
              proposedPayload: proposal.payload as Prisma.InputJsonValue,
              originalSnapshot: (proposal.snapshot ?? undefined) as Prisma.InputJsonValue | undefined,
              preview: proposal.preview as Prisma.InputJsonValue,
              expectedVersion: proposal.expectedVersion,
              expectedFingerprint: proposal.fingerprint,
              proposalHash: sha256Hex(
                canonicalProposal({
                  actionType: handler.actionType,
                  targetEntityType: handler.targetEntityType,
                  targetEntityId: proposal.targetEntityId,
                  payload: proposal.payload,
                  snapshot: proposal.snapshot,
                  expectedVersion: proposal.expectedVersion,
                  fingerprint: proposal.fingerprint,
                }),
              ),
            },
          });
        }
        await recordApprovalEvent(tx, {
          requestId: request.id,
          type: 'REQUEST_CREATED',
          actorType,
          actorId: actor.id,
          correlationId: input.correlationId ?? null,
          metadata: { itemCount: validated.length, actionType: handler.actionType },
        });
        return request;
      });
      const items = await loadApprovalItems(prisma, created.id);
      return toRequestView(actor, created, items);
    } catch (error) {
      if (isUniqueViolation(error) && attempt < 4) continue;
      // Lost an idempotency race: return the winner instead of failing.
      if (isUniqueViolation(error) && input.idempotencyKey) {
        const existing = await loadApprovalRequest(prisma, input.idempotencyKey).catch(() => null);
        const byKey = existing ?? (await prisma.approvalRequest.findUnique({ where: { idempotencyKey: input.idempotencyKey } }));
        if (byKey) {
          const items = await loadApprovalItems(prisma, byKey.id);
          return toRequestView(actor, byKey, items);
        }
      }
      throw error;
    }
  }
  throw new ApprovalDomainError('Could not allocate a unique approval reference. Try again.', 'INTERNAL_ERROR');
}
