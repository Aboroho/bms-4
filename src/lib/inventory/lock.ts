import "server-only";

import { Prisma, type Prisma as PrismaTypes } from "@prisma/client";

export type LockedBalance = { variantId: string; onHand: number; reserved: number; pendingInspection: number; damaged: number; version: number };

export async function lockStoreInventory(tx: PrismaTypes.TransactionClient, storeId: string, variantIds: readonly string[]): Promise<LockedBalance[]> {
  const ids = [...new Set(variantIds)].sort();
  if (ids.length === 0) return [];
  for (const variantId of ids) {
    await tx.storeInventory.upsert({
      where: { storeId_variantId: { storeId, variantId } },
      create: { storeId, variantId, onHand: 0, reserved: 0, pendingInspection: 0, damaged: 0 },
      update: {},
    });
  }
  return tx.$queryRaw<LockedBalance[]>(Prisma.sql`
    SELECT variantId, onHand, reserved, pendingInspection, damaged, version
    FROM StoreInventory
    WHERE storeId = ${storeId} AND variantId IN (${Prisma.join(ids)})
    ORDER BY variantId
    FOR UPDATE
  `);
}
