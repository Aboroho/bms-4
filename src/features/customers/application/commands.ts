import 'server-only';
import { type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import type { CustomerInput } from '@/features/customers/schemas/customers.schema';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';


export async function createCustomer(user: SessionUser, input: CustomerInput, transaction?: Tx): Promise<{ id: string; code: string }> {
  const create = async (tx: Tx) => {
    const code = await nextDocumentNumber(tx, 'CUSTOMER');
    const customer = await tx.customer.create({
      data: {
        code,
        name: input.name,
        primaryPhone: input.primaryPhone,
        altPhone: input.altPhone,
        email: input.email,
        notes: input.notes,
        addresses: {
          create: input.addresses.map((address, index) => ({
            label: address.label,
            addressLine: address.addressLine,
            district: address.district,
            upazila: address.upazila,
            postCode: address.postCode,
            isDefault: address.isDefault || index === 0,
          })),
        },
      },
      select: { id: true, code: true },
    });
    await recordActivity(tx, user, {
      module: 'customers',
      action: 'CUSTOMER_CREATED',
      entityType: 'Customer',
      entityId: customer.id,
      entityRef: customer.code,
      afterData: { name: input.name, phone: input.primaryPhone },
    });
    return customer;
  };
  return transaction ? create(transaction) : withTransaction(create);
}

export async function updateCustomer(user: SessionUser, input: CustomerInput & { id: string }, transaction?: Tx): Promise<void> {
  const update = async (tx: Tx) => {
    const existing = await tx.customer.findUnique({ where: { id: input.id }, select: { id: true, name: true, primaryPhone: true, addresses: { select: { id: true } } } });
    if (!existing) throw new NotFoundError('Customer');
    const ownedAddressIds = new Set(existing.addresses.map((address) => address.id));
    const requestedAddressIds = input.addresses.map((address) => address.id).filter((id): id is string => Boolean(id));
    if (new Set(requestedAddressIds).size !== requestedAddressIds.length) {
      throw new ValidationError('A customer address may only be included once.');
    }
    if (requestedAddressIds.some((id) => !ownedAddressIds.has(id))) throw new NotFoundError('Customer address');
    if (existing.primaryPhone && existing.primaryPhone !== input.primaryPhone) {
      const hasOrders = await tx.order.count({ where: { customerId: existing.id } });
      if (hasOrders > 0) {
        // Historical orders keep their phone snapshot; the profile phone can change.
        await tx.customer.update({ where: { id: input.id }, data: { metadata: { phoneChangedAt: new Date().toISOString(), previousPhone: existing.primaryPhone } } });
      }
    }
    await tx.customer.update({
      where: { id: input.id },
      data: {
        name: input.name,
        primaryPhone: input.primaryPhone,
        altPhone: input.altPhone,
        email: input.email,
        notes: input.notes,
      },
    });
    const keepIds = input.addresses.map((address) => address.id).filter(Boolean) as string[];
    await tx.customerAddress.deleteMany({ where: { customerId: input.id, ...(keepIds.length ? { id: { notIn: keepIds } } : {}) } });
    for (const [index, address] of input.addresses.entries()) {
      if (address.id) {
        await tx.customerAddress.update({
          where: { id: address.id },
          data: { label: address.label, addressLine: address.addressLine, district: address.district, upazila: address.upazila, postCode: address.postCode, isDefault: address.isDefault || index === 0 },
        });
      } else {
        await tx.customerAddress.create({
          data: {
            customerId: input.id,
            label: address.label,
            addressLine: address.addressLine,
            district: address.district,
            upazila: address.upazila,
            postCode: address.postCode,
            isDefault: address.isDefault || index === 0,
          },
        });
      }
    }
    // Exactly one default address
    const addresses = await tx.customerAddress.findMany({ where: { customerId: input.id }, orderBy: { createdAt: 'asc' }, select: { id: true, isDefault: true } });
    const defaults = addresses.filter((address) => address.isDefault);
    if (defaults.length > 1) {
      for (const extra of defaults.slice(1)) {
        await tx.customerAddress.update({ where: { id: extra.id }, data: { isDefault: false } });
      }
    }
    await recordActivity(tx, user, {
      module: 'customers',
      action: 'CUSTOMER_UPDATED',
      entityType: 'Customer',
      entityId: input.id,
      entityRef: input.name,
      beforeData: { name: existing.name, phone: existing.primaryPhone },
      afterData: { name: input.name, phone: input.primaryPhone },
    });
  };
  if (transaction) await update(transaction);
  else await withTransaction(update);
}

export async function archiveCustomer(user: SessionUser, id: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
    if (!customer) throw new NotFoundError('Customer');
    if (customer.status === 'ARCHIVED') return;
    await tx.customer.update({ where: { id }, data: { status: 'ARCHIVED', archivedAt: new Date() } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_ARCHIVED', entityType: 'Customer', entityId: id, entityRef: customer.name, reason });
  });
}

/**
 * Bulk status change from the customer list (spec 6.1).
 *
 * Every profile is written in one transaction so a bad id cannot leave the
 * batch half-done. Archiving stamps `archivedAt`; un-archiving clears it.
 * Inactive is a softer flag and leaves `archivedAt` alone.
 */
export async function bulkSetCustomerStatus(
  user: SessionUser,
  input: { ids: string[]; status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; reason?: string | null },
): Promise<{ updated: number }> {
  const ids = [...new Set(input.ids)].filter(Boolean);
  if (ids.length === 0) throw new ValidationError('Select at least one customer.');
  if (ids.length > 200) throw new ValidationError('Select at most 200 customers at a time.');

  return withTransaction(async (tx) => {
    const found = await tx.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, status: true } });
    const changed = found.filter((customer) => customer.status !== input.status);
    if (changed.length === 0) return { updated: 0 };

    await tx.customer.updateMany({
      where: { id: { in: changed.map((customer) => customer.id) } },
      data: {
        status: input.status,
        archivedAt: input.status === 'ARCHIVED' ? new Date() : input.status === 'ACTIVE' ? null : undefined,
      },
    });
    await recordActivity(tx, user, {
      module: 'customers',
      action: 'CUSTOMER_STATUS_BULK',
      entityType: 'Customer',
      afterData: { status: input.status, ids: changed.map((customer) => customer.id) },
      reason: input.reason ?? null,
    });
    return { updated: changed.length };
  });
}

export async function restoreCustomer(user: SessionUser, id: string): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.customer.update({ where: { id }, data: { status: 'ACTIVE', archivedAt: null } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_RESTORED', entityType: 'Customer', entityId: id });
  });
}

/** Deletion is blocked when the customer has orders (financial history). */
export async function deleteCustomer(user: SessionUser, id: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id }, select: { id: true, name: true, _count: { select: { orders: true } } } });
    if (!customer) throw new NotFoundError('Customer');
    if (customer._count.orders > 0) {
      throw new DomainError('This customer has orders and cannot be deleted. Archive the profile instead.', 'HAS_ORDERS');
    }
    await tx.customer.delete({ where: { id } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_DELETED', entityType: 'Customer', entityId: id, entityRef: customer.name, reason });
  });
}
