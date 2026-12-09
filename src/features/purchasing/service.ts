import "server-only";

import { Prisma, MovementBucket, MovementType } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";
import { hasPermission } from "@/lib/permissions/check";
import { prisma } from "@/lib/db";
import { lockStoreInventory } from "@/lib/inventory/lock";
import { nextDocumentNumber } from "@/lib/db/sequence";
import { writeActivity } from "@/lib/activity/write";
import { money } from "@/lib/money";
import { requestFingerprint } from "@/lib/idempotency/hash";
import type { PurchaseInput, ReceivePurchaseInput } from "@/features/purchasing/schemas";

function payloadHash(input: unknown): string { return requestFingerprint(input); }
function isFuture(value: Date): boolean { return value.getTime() > Date.now(); }

export async function createPurchase(actor: Actor, input: PurchaseInput) {
  assertStoreAccess(actor, input.storeId);
  const requestHash = payloadHash({ ...input, idempotencyKey: undefined });
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.idempotencyKey.findUnique({ where: { key: input.idempotencyKey } });
      if (existing) {
        if (existing.operation !== "purchase.create" || existing.requestHash !== requestHash || !existing.resultRecordId) throw new Error("This request key was already used for another operation.");
        return { id: existing.resultRecordId, number: "Already recorded" };
      }
      const purchasedAt = new Date(input.purchasedAt);
      if (Number.isNaN(purchasedAt.getTime()) || isFuture(purchasedAt)) throw new Error("Purchase date cannot be in the future.");
      const [supplier, store, variants] = await Promise.all([
        tx.supplier.findUnique({ where: { id: input.supplierId }, select: { id: true, name: true, phone: true, status: true } }),
        tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, status: true } }),
        tx.variant.findMany({ where: { id: { in: input.lines.map((line) => line.variantId) }, status: "ACTIVE", product: { status: "ACTIVE" } }, select: { id: true, sku: true, label: true, productId: true, product: { select: { title: true } } } }),
      ]);
      if (!supplier || supplier.status !== "ACTIVE") throw new Error("Choose an active supplier.");
      if (!store || store.status !== "ACTIVE") throw new Error("Choose an active receiving store.");
      if (variants.length !== input.lines.length) throw new Error("One or more product variants are no longer active. Reload the product list.");
      const number = await nextDocumentNumber(tx, "PUR");
      const purchase = await tx.purchase.create({
        data: {
          number, supplierId: supplier.id, supplierNameSnapshot: supplier.name, supplierPhoneSnapshot: supplier.phone,
          storeId: store.id, purchasedAt, invoiceNumber: input.invoiceNumber || null, note: input.note.trim() || null,
          createdById: actor.id, idempotencyKey: input.idempotencyKey,
          lines: { create: input.lines.map((line) => {
            const variant = variants.find((item) => item.id === line.variantId);
            if (!variant) throw new Error("A selected variant could not be loaded.");
            return {
              productId: variant.productId, variantId: variant.id, productTitle: variant.product.title,
              variantLabel: variant.label, sku: variant.sku, quantityOrdered: line.quantity,
              plannedUnitCost: line.plannedUnitCost ? money(line.plannedUnitCost).toFixed(2) : null,
            };
          }) },
        },
        select: { id: true, number: true },
      });
      await tx.idempotencyKey.create({ data: { key: input.idempotencyKey, operation: "purchase.create", actorId: actor.id, requestHash, resultRecordId: purchase.id } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "PURCHASING", recordType: "Purchase", recordId: purchase.id, action: "Purchase created", after: { number: purchase.number, supplier: supplier.name, lineCount: input.lines.length } });
      return purchase;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.idempotencyKey.findUnique({ where: { key: input.idempotencyKey } });
      if (existing?.operation === "purchase.create" && existing.requestHash === requestHash && existing.resultRecordId) {
        const purchase = await prisma.purchase.findUnique({ where: { id: existing.resultRecordId }, select: { id: true, number: true } });
        if (purchase) return purchase;
      }
      throw new Error("This purchase was already submitted. Refresh before trying again.");
    }
    throw error;
  }
}

export async function receivePurchase(actor: Actor, input: ReceivePurchaseInput) {
  assertStoreAccess(actor, input.storeId);
  const requestHash = payloadHash({ ...input, idempotencyKey: undefined });
  const canOverReceive = hasPermission(actor, "purchases.receive_over");
  if (input.overReceive && !canOverReceive) throw new Error("You are not allowed to over-receive this purchase.");
  try {
    return await prisma.$transaction(async (tx) => {
      const existingRequest = await tx.purchaseReceipt.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true, purchaseId: true, requestHash: true } });
      if (existingRequest) {
        if (existingRequest.purchaseId !== input.purchaseId || existingRequest.requestHash !== requestHash) {
          throw new Error("This receiving key was already used for a different receipt request.");
        }
        return { id: existingRequest.id, alreadyRecorded: true };
      }
      const purchase = await tx.purchase.findUnique({ where: { id: input.purchaseId }, include: { lines: true } });
      if (!purchase) throw new Error("Purchase not found.");
      if (purchase.status === "CANCELLED" || purchase.status === "RECEIVED") throw new Error("This purchase is not open for receiving.");
      const receivedAt = new Date(input.receivedAt);
      if (Number.isNaN(receivedAt.getTime()) || isFuture(receivedAt)) throw new Error("Receiving date cannot be in the future.");
      const selectedLines = input.lines.filter((line) => line.quantity > 0);
      const purchaseLineIds = new Set(purchase.lines.map((line) => line.id));
      if (selectedLines.some((line) => !purchaseLineIds.has(line.purchaseLineId))) throw new Error("A receiving line does not belong to this purchase.");
      const overLines = selectedLines.filter((line) => {
        const purchaseLine = purchase.lines.find(({ id }) => id === line.purchaseLineId);
        return purchaseLine ? purchaseLine.quantityReceived + line.quantity > purchaseLine.quantityOrdered : false;
      });
      if (overLines.length && !input.overReceive) throw new Error("Received quantity exceeds the remaining quantity. Enable administrator over-receive with a reason to continue.");
      if (overLines.length && !input.overReceiveReason.trim()) throw new Error("Add an over-receive reason.");
      const variants = new Map(purchase.lines.map((line) => [line.id, line.variantId]));
      const variantIds = selectedLines.map((line) => variants.get(line.purchaseLineId)).filter((value): value is string => Boolean(value));
      const balances = await lockStoreInventory(tx, input.storeId, variantIds);
      const balanceByVariant = new Map(balances.map((balance) => [balance.variantId, balance]));
      const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, status: true } });
      if (!store || store.status !== "ACTIVE") throw new Error("Choose an active receiving store.");
      const receipt = await tx.purchaseReceipt.create({
        data: { purchaseId: purchase.id, storeId: input.storeId, receivedAt, note: input.note.trim() || null, receiverId: actor.id, idempotencyKey: input.idempotencyKey, requestHash },
        select: { id: true },
      });
      for (const line of selectedLines) {
        const purchaseLine = purchase.lines.find(({ id }) => id === line.purchaseLineId);
        if (!purchaseLine) throw new Error("Purchase line not found.");
        const balance = balanceByVariant.get(purchaseLine.variantId);
        if (!balance) throw new Error("Could not lock the stock balance.");
        const unitCost = money(line.actualUnitCost);
        const lineTotal = money(unitCost.mul(line.quantity));
        await tx.purchaseReceiptLine.create({ data: { receiptId: receipt.id, purchaseLineId: purchaseLine.id, variantId: purchaseLine.variantId, quantity: line.quantity, actualUnitCost: unitCost.toFixed(2), lineTotal: lineTotal.toFixed(2) } });
        await tx.purchaseLine.update({ where: { id: purchaseLine.id }, data: { quantityReceived: { increment: line.quantity } } });
        await tx.storeInventory.update({ where: { storeId_variantId: { storeId: input.storeId, variantId: purchaseLine.variantId } }, data: { onHand: { increment: line.quantity }, version: { increment: 1 } } });
        await tx.inventoryMovement.create({ data: { storeId: input.storeId, variantId: purchaseLine.variantId, bucket: MovementBucket.ON_HAND, type: MovementType.PURCHASE_RECEIPT, quantity: line.quantity, resultingBalance: balance.onHand + line.quantity, referenceType: "PURCHASE_RECEIPT", referenceId: receipt.id, reason: "Purchase receipt", note: input.note.trim() || null, actorId: actor.id, actorLabel: actor.name, occurredAt: receivedAt } });
      }
      const freshLines = await tx.purchaseLine.findMany({ where: { purchaseId: purchase.id }, select: { quantityOrdered: true, quantityReceived: true } });
      const status = freshLines.every((line) => line.quantityReceived >= line.quantityOrdered) ? "RECEIVED" : freshLines.some((line) => line.quantityReceived > 0) ? "PARTIALLY_RECEIVED" : "PENDING";
      await tx.purchase.update({ where: { id: purchase.id }, data: { status, version: { increment: 1 } } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "PURCHASING", recordType: "PurchaseReceipt", recordId: receipt.id, action: "Stock received", reason: overLines.length ? input.overReceiveReason : input.note, after: { purchaseNumber: purchase.number, receivedLineCount: selectedLines.length, storeId: input.storeId, overReceived: overLines.length > 0 } });
      return { id: receipt.id, alreadyRecorded: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.purchaseReceipt.findUnique({ where: { idempotencyKey: input.idempotencyKey }, select: { id: true, purchaseId: true, requestHash: true } });
      if (existing?.purchaseId === input.purchaseId && existing.requestHash === requestHash) return { id: existing.id, alreadyRecorded: true };
      throw new Error("This receipt may have already been submitted. Refresh before retrying.");
    }
    throw error;
  }
}
