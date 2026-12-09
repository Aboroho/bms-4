import "server-only";

import { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { normalizeBangladeshPhone } from "@/lib/phone";
import { writeActivity } from "@/lib/activity/write";
import type { CustomerCreateInput, CustomerStatusInput, CustomerUpdateInput } from "@/features/customers/schemas";

function normalizeOptionalPhone(value: string, label: string): string | null {
  if (!value.trim()) return null;
  const normalized = normalizeBangladeshPhone(value);
  if (!normalized) throw new Error(`${label} must be a valid Bangladesh mobile number.`);
  return normalized;
}

async function assertCustomerStoreAccess(
  tx: Prisma.TransactionClient,
  actor: Actor,
  customer: { id: string; homeStoreId: string | null },
) {
  if (actor.isAdministrator) return;
  if (customer.homeStoreId && actor.assignedStoreIds.includes(customer.homeStoreId)) return;
  if (actor.assignedStoreIds.length) {
    const order = await tx.order.findFirst({
      where: { customerId: customer.id, storeId: { in: actor.assignedStoreIds } },
      select: { id: true },
    });
    if (order) return;
  }
  throw new Error("You do not have access to this customer through an assigned store.");
}

export async function createCustomer(actor: Actor, input: CustomerCreateInput) {
  assertStoreAccess(actor, input.storeId);
  const phone = normalizeOptionalPhone(input.phone, "Primary phone");
  const alternatePhone = normalizeOptionalPhone(input.alternatePhone, "Alternative phone");
  if (phone && alternatePhone && phone === alternatePhone) throw new Error("Primary and alternative phone numbers must be different.");

  return prisma.$transaction(async (tx) => {
    const store = await tx.store.findUnique({ where: { id: input.storeId }, select: { id: true, status: true } });
    if (!store || store.status !== "ACTIVE") throw new Error("Choose an active store.");
    const customer = await tx.customer.create({
      data: {
        name: input.name,
        phone,
        normalizedPhone: phone,
        alternatePhone,
        normalizedAltPhone: alternatePhone,
        note: input.note || null,
        homeStoreId: store.id,
        createdById: actor.id,
        ...(input.addressLine && input.district ? { addresses: { create: {
          label: input.addressLabel || null,
          addressLine: input.addressLine,
          district: input.district,
          area: input.area || null,
          isDefault: true,
        } } } : {}),
      },
      select: { id: true, name: true },
    });
    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "CUSTOMERS",
      recordType: "Customer",
      recordId: customer.id,
      action: "Customer created",
      after: { name: customer.name, storeId: store.id, hasAddress: Boolean(input.addressLine) },
    });
    return customer;
  });
}

export async function updateCustomer(actor: Actor, customerId: string, input: CustomerUpdateInput) {
  const phone = normalizeOptionalPhone(input.phone, "Primary phone");
  const alternatePhone = normalizeOptionalPhone(input.alternatePhone, "Alternative phone");
  if (phone && alternatePhone && phone === alternatePhone) throw new Error("Primary and alternative phone numbers must be different.");

  return prisma.$transaction(async (tx) => {
    const current = await tx.customer.findUnique({ where: { id: customerId }, include: { addresses: true } });
    if (!current) throw new Error("Customer not found.");
    await assertCustomerStoreAccess(tx, actor, current);
    if (current.version !== input.version) throw new Error("This customer changed after you opened the form. Reload and try again.");

    const update = await tx.customer.updateMany({
      where: { id: customerId, version: input.version },
      data: {
        name: input.name,
        phone,
        normalizedPhone: phone,
        alternatePhone,
        normalizedAltPhone: alternatePhone,
        note: input.note || null,
        version: { increment: 1 },
      },
    });
    if (update.count !== 1) throw new Error("This customer changed in another session. Reload and try again.");

    const existingAddress = current.addresses.find((address) => address.isDefault) ?? current.addresses[0];
    let addressUpdated = false;
    if (input.addressLine && input.district) {
      const addressData = {
        label: input.addressLabel || null,
        addressLine: input.addressLine,
        district: input.district,
        area: input.area || null,
        isDefault: true,
      };
      if (existingAddress) await tx.customerAddress.update({ where: { id: existingAddress.id }, data: addressData });
      else await tx.customerAddress.create({ data: { customerId, ...addressData } });
      addressUpdated = true;
    } else if (existingAddress) {
      await tx.customerAddress.delete({ where: { id: existingAddress.id } });
      addressUpdated = true;
    }

    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "CUSTOMERS",
      recordType: "Customer",
      recordId: customerId,
      action: "Customer updated",
      before: { name: current.name, status: current.status, version: current.version },
      after: { name: input.name, status: current.status, version: input.version + 1, addressUpdated },
    });
    return { id: customerId, name: input.name };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

export async function setCustomerStatus(actor: Actor, input: CustomerStatusInput) {
  if (input.status === "ARCHIVED" && !actor.isAdministrator && !actor.permissions.has("customers.archive")) throw new Error("You are not allowed to archive customers.");
  if (input.status !== "ARCHIVED" && !actor.isAdministrator && !actor.permissions.has("customers.restore")) throw new Error("You are not allowed to restore customers.");
  return prisma.$transaction(async (tx) => {
    const current = await tx.customer.findUnique({ where: { id: input.customerId }, select: { id: true, name: true, status: true, version: true, homeStoreId: true } });
    if (!current) throw new Error("Customer not found.");
    await assertCustomerStoreAccess(tx, actor, current);
    if (current.version !== input.version) throw new Error("This customer changed after you opened the form. Reload and try again.");
    const updated = await tx.customer.updateMany({
      where: { id: current.id, version: input.version },
      data: { status: input.status, version: { increment: 1 } },
    });
    if (updated.count !== 1) throw new Error("This customer changed in another session. Reload and try again.");
    await writeActivity(tx, {
      actorId: actor.id,
      actorLabel: actor.name,
      module: "CUSTOMERS",
      recordType: "Customer",
      recordId: current.id,
      action: input.status === "ARCHIVED" ? "Customer archived" : "Customer restored",
      before: { status: current.status, version: current.version },
      after: { status: input.status, version: current.version + 1 },
    });
    return { id: current.id, name: current.name, status: input.status, version: current.version + 1 };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}
