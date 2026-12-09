import "server-only";

import type { Prisma } from "@prisma/client";

export async function nextDocumentNumber(tx: Prisma.TransactionClient, prefix: "ORD" | "PUR" | "TR" | "ADJ"): Promise<string> {
  const sequence = await tx.documentSequence.upsert({
    where: { name: prefix },
    create: { name: prefix, value: 1 },
    update: { value: { increment: 1 } },
    select: { value: true },
  });
  return `${prefix}-${String(sequence.value).padStart(6, "0")}`;
}
