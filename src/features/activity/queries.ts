import "server-only";

import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

export async function getActivity(actor: Actor, query?: string) {
  const where = query ? { OR: [{ action: { contains: query } }, { recordType: { contains: query } }, { recordId: { contains: query } }, { actorLabel: { contains: query } }] } : {};
  const rows = await prisma.activityLog.findMany({
    where, orderBy: { occurredAt: "desc" }, take: 100,
    select: { id: true, actorLabel: true, module: true, recordType: true, recordId: true, action: true, reason: true, occurredAt: true },
  });
  return rows;
}
