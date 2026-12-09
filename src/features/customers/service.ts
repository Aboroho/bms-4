import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { normalizePhone } from '@/lib/validation/phone';
import type { CustomerInput } from '@/features/customers/schemas';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Customers are matched by phone, but phones are deliberately NOT unique and
 * records are never auto-merged: two people can share a number, and staff must
 * choose the right profile. Search returns all matches with order history hints.
 */
export type CustomerMatch = {
  id: string;
  code: string;
  name: string;
  primaryPhone: string | null;
  altPhone: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  orderCount: number;
  lastOrderAt: Date | null;
  defaultAddress: { addressLine: string; district: string; upazila: string | null } | null;
};

export async function findCustomersByPhone(rawPhone: string): Promise<CustomerMatch[]> {
  const phone = normalizePhone(rawPhone) ?? rawPhone;
  if (!phone) return [];
  const customers = await prisma.customer.findMany({
    where: {
      OR: [{ primaryPhone: { startsWith: phone } }, { altPhone: { startsWith: phone } }, { primaryPhone: { contains: phone } }],
      status: { not: 'ARCHIVED' },
    },
    take: 8,
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      code: true,
      name: true,
      primaryPhone: true,
      altPhone: true,
      status: true,
      addresses: { take: 1, orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }], select: { addressLine: true, district: true, upazila: true } },
      _count: { select: { orders: true } },
      orders: { take: 1, orderBy: { createdAt: 'desc' }, select: { createdAt: true } },
    },
  });
  return customers.map((customer) => ({
    id: customer.id,
    code: customer.code,
    name: customer.name,
    primaryPhone: customer.primaryPhone,
    altPhone: customer.altPhone,
    status: customer.status,
    orderCount: customer._count.orders,
    lastOrderAt: customer.orders[0]?.createdAt ?? null,
    defaultAddress: customer.addresses[0] ?? null,
  }));
}

export async function getCustomer(id: string): Promise<CustomerMatch & { notes: string | null; email: string | null; addresses: Array<{ id: string; label: string | null; addressLine: string; district: string; upazila: string | null; isDefault: boolean }> }> {
  const customer = await prisma.customer.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      name: true,
      primaryPhone: true,
      altPhone: true,
      email: true,
      notes: true,
      status: true,
      addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }], select: { id: true, label: true, addressLine: true, district: true, upazila: true, isDefault: true } },
      _count: { select: { orders: true } },
      orders: { take: 1, orderBy: { createdAt: 'desc' }, select: { createdAt: true } },
    },
  });
  if (!customer) throw new NotFoundError('Customer');
  return {
    id: customer.id,
    code: customer.code,
    name: customer.name,
    primaryPhone: customer.primaryPhone,
    altPhone: customer.altPhone,
    email: customer.email,
    notes: customer.notes,
    status: customer.status,
    orderCount: customer._count.orders,
    lastOrderAt: customer.orders[0]?.createdAt ?? null,
    defaultAddress: customer.addresses[0] ?? null,
    addresses: customer.addresses,
  };
}

export async function createCustomer(user: SessionUser, input: CustomerInput): Promise<{ id: string; code: string }> {
  return withTransaction(async (tx) => {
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
  });
}

export async function updateCustomer(user: SessionUser, input: CustomerInput & { id: string }): Promise<void> {
  await withTransaction(async (tx) => {
    const existing = await tx.customer.findUnique({ where: { id: input.id }, select: { id: true, name: true, primaryPhone: true, addresses: { select: { id: true } } } });
    if (!existing) throw new NotFoundError('Customer');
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
  });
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

export async function restoreCustomer(user: SessionUser, id: string): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.customer.update({ where: { id }, data: { status: 'ACTIVE', archivedAt: null } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_RESTORED', entityType: 'Customer', entityId: id });
  });
}

export async function listCustomers(params: { q?: string; status?: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; page: number; pageSize: number }) {
  const where: Prisma.CustomerWhereInput = {
    ...(params.q
      ? {
          OR: [
            { name: { contains: params.q } },
            { code: { contains: params.q } },
            { primaryPhone: { contains: params.q } },
            { altPhone: { contains: params.q } },
          ],
        }
      : {}),
    ...(params.status && params.status !== 'ALL' ? { status: params.status } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        code: true,
        name: true,
        primaryPhone: true,
        status: true,
        addresses: { take: 1, where: { isDefault: true }, select: { district: true } },
        _count: { select: { orders: true } },
        updatedAt: true,
      },
    }),
    prisma.customer.count({ where }),
  ]);
  return { rows, total };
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
