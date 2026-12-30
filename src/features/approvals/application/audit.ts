import type { ApprovalEventType, Prisma } from '@prisma/client';
import type { Tx } from '@/lib/db';

/**
 * Append-only approval audit events. Every lifecycle transition writes one
 * through here inside the same transaction as the state change, so history
 * can never diverge from the recorded state. Events carry no payloads,
 * credentials, or secrets — only ids, statuses, and safe metadata.
 */
export type ApprovalEventInput = {
  requestId: string;
  itemId?: string | null;
  type: ApprovalEventType;
  actorType: 'USER' | 'AGENT' | 'SYSTEM';
  actorId?: string | null;
  correlationId?: string | null;
  metadata?: Record<string, unknown> | null;
};

export async function recordApprovalEvent(tx: Tx, input: ApprovalEventInput): Promise<void> {
  await tx.approvalEvent.create({
    data: {
      requestId: input.requestId,
      itemId: input.itemId ?? null,
      type: input.type,
      actorType: input.actorType,
      actorId: input.actorId ?? null,
      correlationId: input.correlationId ?? null,
      metadata: (input.metadata ?? undefined) as Prisma.InputJsonValue | undefined,
    },
  });
}
