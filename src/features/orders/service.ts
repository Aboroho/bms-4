import "server-only";

import { Prisma, MovementBucket, MovementType } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { normalizeBangladeshPhone } from "@/lib/phone";
import { money } from "@/lib/money";
import { allocateOrderDiscount, calculateOrderTotals, effectiveSellingPrice } from "@/features/orders/calculations";
import type { OrderCreateInput } from "@/features/orders/schemas";
import { lockStoreInventory } from "@/lib/inventory/lock";
import { nextDocumentNumber } from "@/lib/db/sequence";
import { writeActivity } from "@/lib/activity/write";
import { requestFingerprint } from "@/lib/idempotency/hash";

function getRequestHash(input: OrderCreateInput): string {
  return requestFingerprint({ ...input, idempotencyKey: undefined });
}

export async function findCustomerMatches(actor: Actor, storeId: string, phoneInput: string) {
  assertStoreAccess(actor, storeId);
  const normalized = normalizeBangladeshPhone(phoneInput);
  if (!normalized) return [];
  const matches = await prisma.customer.findMany({
    where: {
      status: { not: "ARCHIVED" },
      OR: [{ normalizedPhone: normalized }, { normalizedAltPhone: normalized }],
      AND: [{ OR: [{ homeStoreId: storeId }, { orders: { some: { storeId } } }] }],
    },
    take: 10,
    select: {
      id: true, name: true, phone: true, alternatePhone: true,
      addresses: { select: { id: true, label: true, addressLine: true, district: true, area: true, additionalInfo: true, isDefault: true }, orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] },
      _count: { select: { orders: { where: { storeId } } } },
      orders: { where: { storeId }, orderBy: { orderAt: "desc" }, take: 1, select: { orderAt: true } },
    },
  });
  return matches.map((customer) => ({
    id: customer.id, name: customer.name, phone: customer.phone, alternatePhone: customer.alternatePhone,
    addresses: customer.addresses, orderCount: customer._count.orders, lastOrderAt: customer.orders[0]?.orderAt?.toISOString() ?? null,
  }));
}

export async function createOrder(actor: Actor, input: OrderCreateInput) {
  assertStoreAccess(actor, input.storeId);
  const requestHash = getRequestHash(input);
  const canEditPrice = actor.isAdministrator || actor.permissions.has("orders.edit_price");
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.idempotencyKey.findUnique({ where: { key: input.idempotencyKey } });
      if (existing) {
        if (existing.operation !== "order.create" || existing.requestHash !== requestHash || !existing.resultRecordId) throw new Error("This request key was already used for another order.");
        const order = await tx.order.findUnique({ where: { id: existing.resultRecordId }, select: { id: true, number: true } });
        if (order) return { ...order, alreadyRecorded: true };
        throw new Error("The original order could not be found. Contact an administrator.");
      }
      const orderAt = new Date(input.orderAt);
      if (Number.isNaN(orderAt.getTime()) || orderAt.getTime() > Date.now()) throw new Error("Order date cannot be in the future.");
      const variants = await tx.variant.findMany({
        where: { id: { in: input.lines.map((line) => line.variantId) }, status: "ACTIVE", product: { status: "ACTIVE" } },
        select: {
          id: true, sku: true, label: true, sellingPrice: true, discountPrice: true, costMode: true, currentCost: true, imageUrl: true,
          product: { select: { id: true, title: true, sellingPrice: true, discountPrice: true, currentCost: true, primaryImageUrl: true, status: true } },
        },
      });
      if (variants.length !== input.lines.length) throw new Error("One or more selected variants are no longer active. Refresh the product list.");
      const variantById = new Map(variants.map((variant) => [variant.id, variant]));
      const balances = await lockStoreInventory(tx, input.storeId, input.lines.map((line) => line.variantId));
      const balanceById = new Map(balances.map((balance) => [balance.variantId, balance]));
      const availabilityProblems: string[] = [];

      const prepared = input.lines.map((line) => {
        const variant = variantById.get(line.variantId);
        const balance = balanceById.get(line.variantId);
        if (!variant || !balance) throw new Error("Selected product stock could not be loaded.");
        const pricing = effectiveSellingPrice(variant.product.sellingPrice, variant.product.discountPrice?.toString() ?? null, variant.sellingPrice?.toString() ?? null, variant.discountPrice?.toString() ?? null);
        const unitPrice = money(line.unitPrice);
        if (unitPrice.lt(0)) throw new Error("Unit price cannot be negative.");
        if (!canEditPrice && unitPrice.toFixed(2) !== pricing.sellingPrice.toFixed(2)) throw new Error(`Price editing permission is required to change ${variant.sku}'s selling price.`);
        const available = balance.onHand - balance.reserved;
        if (input.channel === "IN_STORE" && line.quantity > available) availabilityProblems.push(`${variant.sku}: required ${line.quantity}, available ${available}, short ${Math.max(0, line.quantity - available)}`);
        return { input: line, variant, balance, pricing, unitPrice, available };
      });
      if (availabilityProblems.length) throw new Error(`In-store orders cannot exceed available stock. ${availabilityProblems.join("; ")}`);

      const totals = calculateOrderTotals(
        input.lines.map((line) => ({ quantity: line.quantity, unitPrice: line.unitPrice, discount: line.discountType ? { type: line.discountType, value: line.discountValue || "0" } : null })),
        input.orderDiscountType ? { type: input.orderDiscountType, value: input.orderDiscountValue || "0" } : null,
        input.channel === "IN_STORE" ? 0 : input.deliveryCharge || 0,
      );
      const orderDiscountAllocations = allocateOrderDiscount(totals.lines.map((line) => line.net), totals.orderDiscountAmount);

      let customerId: string | null = input.customerId || null;
      let customerNameSnapshot = input.customerName.trim() || null;
      let phoneSnapshot: string | null = null;
      let alternatePhoneSnapshot: string | null = null;
      let addressSnapshot: string | null = input.addressLine.trim() || null;
      let districtSnapshot: string | null = input.district.trim() || null;
      let areaSnapshot: string | null = input.area.trim() || null;

      const normalizedPhone = input.phone.trim() ? normalizeBangladeshPhone(input.phone) : null;
      const normalizedAlternate = input.alternatePhone.trim() ? normalizeBangladeshPhone(input.alternatePhone) : null;
      if (input.phone.trim() && !normalizedPhone) throw new Error("Enter a valid Bangladesh phone number, such as 01712345678 or +8801712345678.");
      if (input.alternatePhone.trim() && !normalizedAlternate) throw new Error("Enter a valid alternative Bangladesh phone number.");

      if (input.customerId) {
        const customer = await tx.customer.findUnique({ where: { id: input.customerId }, include: { addresses: true } });
        if (!customer || customer.status === "ARCHIVED") throw new Error("Selected customer is unavailable. Choose another customer or enter new data.");
        if (!actor.isAdministrator && customer.homeStoreId !== input.storeId) {
          const storeOrder = await tx.order.findFirst({ where: { customerId: customer.id, storeId: input.storeId }, select: { id: true } });
          if (!storeOrder) throw new Error("This customer is not available to the selected store.");
        }
        customerNameSnapshot = customer.name;
        phoneSnapshot = customer.phone;
        alternatePhoneSnapshot = customer.alternatePhone;
        if (input.addressId) {
          const address = customer.addresses.find(({ id }) => id === input.addressId);
          if (!address) throw new Error("The selected address does not belong to this customer.");
          addressSnapshot = address.addressLine;
          districtSnapshot = address.district;
          areaSnapshot = address.area;
        } else if (input.channel !== "IN_STORE" && (!addressSnapshot || !districtSnapshot)) {
          throw new Error("Select a saved customer address or enter a delivery address.");
        }
        customerId = customer.id;
        if (input.saveAddress && !input.addressId && addressSnapshot && districtSnapshot) {
          await tx.customerAddress.create({ data: { customerId, addressLine: addressSnapshot, district: districtSnapshot, area: areaSnapshot, isDefault: customer.addresses.length === 0 } });
        }
      } else if (input.channel !== "IN_STORE") {
        const normalized = normalizedPhone;
        if (!input.customerName.trim() || !normalized || !addressSnapshot || !districtSnapshot) throw new Error("Online orders need a customer name, valid phone, full address and district.");
        const customer = await tx.customer.create({
          data: {
            name: input.customerName.trim(), phone: normalized, normalizedPhone: normalized,
            alternatePhone: normalizedAlternate, normalizedAltPhone: normalizedAlternate,
            homeStoreId: input.storeId, createdById: actor.id,
            addresses: { create: { addressLine: addressSnapshot, district: districtSnapshot, area: areaSnapshot, isDefault: true } },
          }, select: { id: true, name: true, phone: true, alternatePhone: true },
        });
        customerId = customer.id;
        customerNameSnapshot = customer.name;
        phoneSnapshot = customer.phone;
        alternatePhoneSnapshot = customer.alternatePhone;
      } else if (normalizedPhone && input.customerName.trim()) {
        const customer = await tx.customer.create({ data: { name: input.customerName.trim(), phone: normalizedPhone, normalizedPhone, alternatePhone: normalizedAlternate, normalizedAltPhone: normalizedAlternate, homeStoreId: input.storeId, createdById: actor.id }, select: { id: true, name: true, phone: true, alternatePhone: true } });
        customerId = customer.id;
        customerNameSnapshot = customer.name;
        phoneSnapshot = customer.phone;
        alternatePhoneSnapshot = customer.alternatePhone;
      } else if (normalizedPhone) {
        phoneSnapshot = normalizedPhone;
      }

      if (!input.customerId && input.channel === "IN_STORE") {
        phoneSnapshot = normalizedPhone;
        alternatePhoneSnapshot = normalizedAlternate;
      }

      const isPreOrder = input.channel !== "IN_STORE" && prepared.some(({ input: line, available }) => line.quantity > available);
      const isInStore = input.channel === "IN_STORE";
      const missingCost = isInStore && prepared.some(({ variant }) => (variant.costMode === "OVERRIDE" ? variant.currentCost : variant.product.currentCost) === null);
      const number = await nextDocumentNumber(tx, "ORD");
      const status = isInStore ? "DELIVERED" : isPreOrder ? "PRE_ORDER" : "PENDING";
      const order = await tx.order.create({
        data: {
          number, orderAt, channel: input.channel, status, courierStatus: "UNKNOWN", settlementStatus: isInStore ? "NOT_APPLICABLE" : "UNSETTLED",
          storeId: input.storeId, customerId, createdById: actor.id,
          customerNameSnapshot: customerNameSnapshot || (isInStore ? "Walk-in customer" : null), phoneSnapshot, alternatePhoneSnapshot,
          addressSnapshot, districtSnapshot, areaSnapshot,
          internalNote: input.internalNote.trim() || null, courierNote: input.channel === "IN_STORE" ? null : input.courierNote.trim() || null,
          grossProductAmount: totals.grossProductAmount.toFixed(2), lineDiscountTotal: totals.lineDiscountTotal.toFixed(2),
          orderDiscountType: input.orderDiscountType, orderDiscountValue: input.orderDiscountType ? money(input.orderDiscountValue || 0).toFixed(2) : "0.00",
          orderDiscountAmount: totals.orderDiscountAmount.toFixed(2), netProductAmount: totals.netProductAmount.toFixed(2),
          deliveryCharge: totals.deliveryCharge.toFixed(2), customerCollectable: totals.customerCollectable.toFixed(2),
          amountPaid: isInStore ? totals.customerCollectable.toFixed(2) : null,
          idempotencyKey: input.idempotencyKey,
          lines: {
            create: prepared.map(({ input: line, variant }, index) => ({
              productId: variant.product.id, variantId: variant.id, productTitle: variant.product.title, variantLabel: variant.label, sku: variant.sku,
              imageUrl: variant.imageUrl ?? variant.product.primaryImageUrl,
              listPriceSnapshot: effectiveSellingPrice(variant.product.sellingPrice, variant.product.discountPrice?.toString() ?? null, variant.sellingPrice?.toString() ?? null, variant.discountPrice?.toString() ?? null).listPrice.toFixed(2),
              unitPrice: money(line.unitPrice).toFixed(2), quantity: line.quantity,
              lineDiscountType: line.discountType, lineDiscountValue: line.discountType ? money(line.discountValue || 0).toFixed(2) : "0.00",
              lineDiscountAmount: totals.lines[index]?.discount.toFixed(2) ?? "0.00", lineTotal: totals.lines[index]?.net.toFixed(2) ?? "0.00",
              orderDiscountAllocation: orderDiscountAllocations[index]?.toFixed(2) ?? "0.00",
              productCostSnapshot: isInStore ? (variant.costMode === "OVERRIDE" ? variant.currentCost : variant.product.currentCost) : null,
              status: isInStore ? "DELIVERED" : "PENDING", deliveredAt: isInStore ? new Date() : null,
            })),
          },
        },
        select: { id: true, number: true },
      });

      if (isInStore) {
        for (const { input: line, balance, variant } of prepared) {
          const nextOnHand = balance.onHand - line.quantity;
          await tx.storeInventory.update({ where: { storeId_variantId: { storeId: input.storeId, variantId: line.variantId } }, data: { onHand: { decrement: line.quantity }, version: { increment: 1 } } });
          await tx.inventoryMovement.create({ data: { storeId: input.storeId, variantId: line.variantId, bucket: MovementBucket.ON_HAND, type: MovementType.DISPATCH, quantity: -line.quantity, resultingBalance: nextOnHand, referenceType: "ORDER", referenceId: order.id, reason: "In-store sale", actorId: actor.id, actorLabel: actor.name, occurredAt: new Date() } });
          void variant;
        }
      }
      if (missingCost) await tx.orderWarning.create({ data: { orderId: order.id, type: "INCOMPLETE_COST", message: "One or more order lines have no current-cost snapshot. Profit is incomplete until current cost is maintained manually." } });
      if (isPreOrder) await tx.orderWarning.create({ data: { orderId: order.id, type: "NEGATIVE_STOCK", message: "One or more online order lines exceed available stock. Confirming remains blocked until stock is available." } });
      await tx.idempotencyKey.create({ data: { key: input.idempotencyKey, operation: "order.create", actorId: actor.id, requestHash, resultRecordId: order.id } });
      await writeActivity(tx, {
        actorId: actor.id, actorLabel: actor.name, module: "ORDERS", recordType: "Order", recordId: order.id, action: isInStore ? "In-store order created and delivered" : "Online order created",
        after: { number: order.number, status, channel: input.channel, storeId: input.storeId, lineCount: input.lines.length, customerCollectable: totals.customerCollectable.toFixed(2) },
      });
      return { ...order, alreadyRecorded: false };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existingKey = await prisma.idempotencyKey.findUnique({ where: { key: input.idempotencyKey } });
      if (existingKey?.operation === "order.create" && existingKey.requestHash === requestHash && existingKey.resultRecordId) {
        const existingOrder = await prisma.order.findUnique({ where: { id: existingKey.resultRecordId }, select: { id: true, number: true } });
        if (existingOrder) return { ...existingOrder, alreadyRecorded: true };
      }
      throw new Error("This order may already have been submitted. Refresh the order list before trying again.");
    }
    throw error;
  }
}

export async function confirmOrder(actor: Actor, orderId: string) {
  return prisma.$transaction(async (tx) => {
    const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: { select: { id: true, variantId: true, sku: true, quantity: true, status: true } } } });
    if (!order) throw new Error("Order not found.");
    assertStoreAccess(actor, order.storeId);
    if (order.status !== "PENDING") throw new Error("Only Pending orders can be confirmed. Pre-orders require a separate manual conversion after stock is available.");
    const balances = await lockStoreInventory(tx, order.storeId, order.lines.map((line) => line.variantId));
    const byVariant = new Map(balances.map((balance) => [balance.variantId, balance]));
    const shortages = order.lines.flatMap((line) => {
      const balance = byVariant.get(line.variantId);
      const available = (balance?.onHand ?? 0) - (balance?.reserved ?? 0);
      return line.quantity > available ? [`${line.sku}: required ${line.quantity}, available ${available}, short ${line.quantity - available}`] : [];
    });
    if (shortages.length) throw new Error(`Insufficient available stock: ${shortages.join("; ")}`);
    for (const line of order.lines) {
      const balance = byVariant.get(line.variantId);
      if (!balance) throw new Error("Stock balance could not be locked.");
      await tx.storeInventory.update({ where: { storeId_variantId: { storeId: order.storeId, variantId: line.variantId } }, data: { reserved: { increment: line.quantity }, version: { increment: 1 } } });
      await tx.inventoryMovement.create({ data: { storeId: order.storeId, variantId: line.variantId, bucket: MovementBucket.RESERVED, type: MovementType.RESERVATION, quantity: line.quantity, resultingBalance: balance.reserved + line.quantity, referenceType: "ORDER", referenceId: order.id, reason: "Order confirmed", actorId: actor.id, actorLabel: actor.name } });
      await tx.orderLine.update({ where: { id: line.id }, data: { status: "CONFIRMED", version: { increment: 1 } } });
    }
    await tx.order.update({ where: { id: order.id }, data: { status: "CONFIRMED", version: { increment: 1 } } });
    await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "ORDERS", recordType: "Order", recordId: order.id, action: "Order confirmed and stock reserved", after: { status: "CONFIRMED", lineCount: order.lines.length } });
    return order.number;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function markOrderDispatched(actor: Actor, orderId: string, idempotencyKey: string) {
  const requestHash = requestFingerprint({ operation: "order.dispatch", orderId });
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.idempotencyKey.findUnique({ where: { key: idempotencyKey } });
      if (existing) {
        if (existing.operation !== "order.dispatch" || existing.requestHash !== requestHash) throw new Error("This request key was already used.");
        return existing.resultRecordId ?? orderId;
      }
      const order = await tx.order.findUnique({ where: { id: orderId }, include: { lines: true } });
      if (!order) throw new Error("Order not found.");
      assertStoreAccess(actor, order.storeId);
      if (order.status !== "READY_TO_DISPATCH") throw new Error("Only a Ready to Dispatch order can be marked dispatched.");
      const balances = await lockStoreInventory(tx, order.storeId, order.lines.map((line) => line.variantId));
      const byVariant = new Map(balances.map((balance) => [balance.variantId, balance]));
      for (const line of order.lines) {
        const balance = byVariant.get(line.variantId);
        if (!balance || balance.onHand < line.quantity || balance.reserved < line.quantity) throw new Error(`Stock reservation no longer covers ${line.sku}. Review the order before dispatch.`);
      }
      const variants = await tx.variant.findMany({ where: { id: { in: order.lines.map((line) => line.variantId) } }, select: { id: true, costMode: true, currentCost: true, product: { select: { currentCost: true } } } });
      const byCost = new Map(variants.map((variant) => [variant.id, variant.costMode === "OVERRIDE" ? variant.currentCost : variant.product.currentCost]));
      const dispatchedAt = new Date();
      for (const line of order.lines) {
        const balance = byVariant.get(line.variantId);
        if (!balance) throw new Error("Stock balance could not be locked.");
        await tx.storeInventory.update({ where: { storeId_variantId: { storeId: order.storeId, variantId: line.variantId } }, data: { onHand: { decrement: line.quantity }, reserved: { decrement: line.quantity }, version: { increment: 1 } } });
        await tx.inventoryMovement.createMany({ data: [
          { storeId: order.storeId, variantId: line.variantId, bucket: MovementBucket.ON_HAND, type: MovementType.DISPATCH, quantity: -line.quantity, resultingBalance: balance.onHand - line.quantity, referenceType: "ORDER", referenceId: order.id, reason: "Parcel handed to courier", actorId: actor.id, actorLabel: actor.name, occurredAt: dispatchedAt },
          { storeId: order.storeId, variantId: line.variantId, bucket: MovementBucket.RESERVED, type: MovementType.RESERVATION_RELEASE, quantity: -line.quantity, resultingBalance: balance.reserved - line.quantity, referenceType: "ORDER", referenceId: order.id, reason: "Released on dispatch", actorId: actor.id, actorLabel: actor.name, occurredAt: dispatchedAt },
        ] });
        await tx.orderLine.update({ where: { id: line.id }, data: { status: "DISPATCHED", productCostSnapshot: byCost.get(line.variantId), version: { increment: 1 } } });
        if (byCost.get(line.variantId) === null) await tx.orderWarning.create({ data: { orderId: order.id, type: "INCOMPLETE_COST", message: `Current cost was not set for ${line.sku} when dispatched. Profit is incomplete.` } });
      }
      await tx.order.update({ where: { id: order.id }, data: { status: "DISPATCHED", version: { increment: 1 } } });
      await tx.idempotencyKey.create({ data: { key: idempotencyKey, operation: "order.dispatch", actorId: actor.id, requestHash, resultRecordId: order.id } });
      await writeActivity(tx, { actorId: actor.id, actorLabel: actor.name, module: "ORDERS", recordType: "Order", recordId: order.id, action: "Order dispatched", after: { status: "DISPATCHED", dispatchedAt: dispatchedAt.toISOString(), lineCount: order.lines.length } });
      return order.id;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      const existing = await prisma.idempotencyKey.findUnique({ where: { key: idempotencyKey } });
      if (existing?.operation === "order.dispatch" && existing.requestHash === requestHash) return existing.resultRecordId ?? orderId;
    }
    throw error;
  }
}
