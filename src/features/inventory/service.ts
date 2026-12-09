import "server-only";

import { Prisma, MovementBucket, MovementType } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";
import { prisma } from "@/lib/db";
import { lockStoreInventory } from "@/lib/inventory/lock";
import type { AdjustmentInput } from "@/features/inventory/schemas";
import { nextDocumentNumber } from "@/lib/db/sequence";
import { writeActivity } from "@/lib/activity/write";
import { requestFingerprint } from "@/lib/idempotency/hash";

export async function createInventoryAdjustment(actor: Actor, input: AdjustmentInput) {
  assertStoreAccess(actor, input.storeId);
  const canOverride = hasPermission(actor, "inventory.override");
  if (input.overrideNegative && !canOverride) throw new Error("You are not allowed to override negative available stock.");
  const requestHash = requestFingerprint({ ...input, idempotencyKey: undefined });

  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.idempotencyKey.findUnique({ where: { key: input.idempotencyKey } });
      if (existing) {
        if (existing.requestHash !== requestHash || !existing.resultRecordId) throw new Error("This request key was already used for a different adjustment.");
        return { id: existing.resultRecordId, number: "Already recorded" };
      }
      const variant = await tx.variant.findUnique({
        where: { id: input.variantId },
        select: { id: true, sku: true, label: true, status: true, product: { select: { title: true, status: true } } },
      });
      if (!variant) throw new Error("Product variant not found.");
      if (variant.status !== "ACTIVE" || variant.product.status === "ARCHIVED") throw new Error("Only active variants from non-archived products can be adjusted from the operational inventory picker.");
      const [balance] = await lockStoreInventory(tx, input.storeId, [input.variantId]);
      if (!balance) throw new Error("Could not lock the stock balance. Please retry.");

      const adjustmentNumber = await nextDocumentNumber(tx, "ADJ");
      const signed = input.direction === "INCREASE" ? input.quantity : -input.quantity;
      let resultingBalance: number;
      if (input.bucket === "SELLABLE") {
        resultingBalance = balance.onHand + signed;
        const availableAfter = resultingBalance - balance.reserved;
        if (availableAfter < 0 && !input.overrideNegative) {
          throw new Error(`This would leave ${availableAfter} available units. Apply an administrator stock override with a reason to continue.`);
        }
        await tx.storeInventory.update({
          where: { storeId_variantId: { storeId: input.storeId, variantId: input.variantId } },
          data: { onHand: { increment: signed }, version: { increment: 1 } },
        });
      } else {
        if (balance.damaged < input.quantity) throw new Error(`Only ${balance.damaged} damaged units are recorded at this store.`);
        resultingBalance = balance.damaged - input.quantity;
        await tx.storeInventory.update({
          where: { storeId_variantId: { storeId: input.storeId, variantId: input.variantId } },
          data: { damaged: { decrement: input.quantity }, version: { increment: 1 } },
        });
      }

      await tx.inventoryMovement.create({
        data: {
          storeId: input.storeId,
          variantId: input.variantId,
          bucket: input.bucket === "SELLABLE" ? MovementBucket.ON_HAND : MovementBucket.DAMAGED,
          type: MovementType.ADJUSTMENT,
          quantity: input.bucket === "SELLABLE" ? signed : -input.quantity,
          resultingBalance,
          referenceType: "ADJUSTMENT",
          referenceId: adjustmentNumber,
          reason: input.reason,
          note: input.note.trim() || null,
          actorId: actor.id,
          actorLabel: actor.name,
        },
      });
      await tx.idempotencyKey.create({ data: { key: input.idempotencyKey, operation: "inventory.adjust", actorId: actor.id, requestHash, resultRecordId: adjustmentNumber } });
      await writeActivity(tx, {
        actorId: actor.id, actorLabel: actor.name, module: "INVENTORY", recordType: "InventoryAdjustment", recordId: adjustmentNumber,
        action: "Inventory adjusted", reason: input.note.trim() || input.reason,
        after: { variant: variant.sku, product: variant.product.title, quantity: signed, bucket: input.bucket, storeId: input.storeId, resultingBalance, overrideNegative: input.overrideNegative },
      });
      return { id: adjustmentNumber, number: adjustmentNumber };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.idempotencyKey.findUnique({ where: { key: input.idempotencyKey } });
      if (existing?.requestHash === requestHash && existing.resultRecordId) return { id: existing.resultRecordId, number: existing.resultRecordId };
      throw new Error("This adjustment was already submitted. Refresh the page before trying again.");
    }
    throw error;
  }
}
