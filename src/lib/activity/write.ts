import "server-only";

import { Prisma, type ActivityModule } from "@prisma/client";

function asJson(value: unknown): Prisma.InputJsonValue | undefined {
  if (value === undefined) return undefined;
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

export async function writeActivity(
  tx: Prisma.TransactionClient,
  input: {
    actorId?: string | null;
    actorLabel?: string;
    module: ActivityModule;
    recordType: string;
    recordId: string;
    action: string;
    reason?: string | null;
    before?: unknown;
    after?: unknown;
  },
): Promise<void> {
  await tx.activityLog.create({
    data: {
      actorId: input.actorId ?? null,
      actorLabel: input.actorLabel ?? "System",
      module: input.module,
      recordType: input.recordType,
      recordId: input.recordId,
      action: input.action,
      reason: input.reason ?? null,
      before: asJson(input.before),
      after: asJson(input.after),
    },
  });
}
