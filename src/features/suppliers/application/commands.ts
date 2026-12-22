import 'server-only';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import type { SupplierInput } from '@/features/suppliers/schemas/suppliers.schema';
import { can } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';


export async function createSupplier(user: SessionUser, input: SupplierInput): Promise<{ id: string; code: string }> {
  await assertNameAvailable(input.name);
  return withTransaction(async (tx) => {
    const code = await nextDocumentNumber(tx, 'SUPPLIER');
    const supplier = await tx.supplier.create({
      data: {
        code,
        name: input.name,
        contactPerson: input.contactPerson,
        phone: input.phone,
        email: input.email,
        address: input.address,
        note: input.note,
        isActive: input.isActive,
        createdById: user.id,
        createdByName: user.name,
      },
      select: { id: true, code: true },
    });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: 'SUPPLIER_CREATED',
      entityType: 'Supplier',
      entityId: supplier.id,
      entityRef: supplier.code,
      afterData: { name: input.name },
    });
    return supplier;
  });
}

export async function updateSupplier(user: SessionUser, input: SupplierInput & { id: string }): Promise<void> {
  await assertNameAvailable(input.name, input.id);
  await withTransaction(async (tx) => {
    const existing = await tx.supplier.findUnique({ where: { id: input.id }, select: { id: true, name: true } });
    if (!existing) throw new NotFoundError('Supplier');
    await tx.supplier.update({
      where: { id: input.id },
      data: {
        name: input.name,
        contactPerson: input.contactPerson,
        phone: input.phone,
        email: input.email,
        address: input.address,
        note: input.note,
        isActive: input.isActive,
      },
    });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: 'SUPPLIER_UPDATED',
      entityType: 'Supplier',
      entityId: input.id,
      entityRef: existing.name,
      beforeData: { name: existing.name },
      afterData: { name: input.name },
    });
  });
}

export async function setSupplierActive(user: SessionUser, input: { id: string; isActive: boolean }): Promise<void> {
  await withTransaction(async (tx) => {
    const existing = await tx.supplier.findUnique({ where: { id: input.id }, select: { id: true, name: true } });
    if (!existing) throw new NotFoundError('Supplier');
    await tx.supplier.update({ where: { id: input.id }, data: { isActive: input.isActive } });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: input.isActive ? 'SUPPLIER_RESTORED' : 'SUPPLIER_ARCHIVED',
      entityType: 'Supplier',
      entityId: input.id,
      entityRef: existing.name,
    });
  });
}

/**
 * A supplier with purchase history can only be archived: deleting it would orphan
 * the purchases that point at it. Suppliers with no history may be removed.
 */
export async function deleteSupplier(user: SessionUser, input: { id: string }): Promise<void> {
  await withTransaction(async (tx) => {
    const existing = await tx.supplier.findUnique({
      where: { id: input.id },
      select: { id: true, name: true, _count: { select: { purchases: true } } },
    });
    if (!existing) throw new NotFoundError('Supplier');
    if (existing._count.purchases > 0) {
      throw new DomainError('This supplier has purchase history. Archive it instead.', 'CONFLICT');
    }
    await tx.supplier.delete({ where: { id: input.id } });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: 'SUPPLIER_DELETED',
      entityType: 'Supplier',
      entityId: input.id,
      entityRef: existing.name,
    });
  });
}

async function assertNameAvailable(name: string, exceptId?: string) {
  const clash = await prisma.supplier.findFirst({
    where: { name, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw new DomainError('A supplier with this name already exists.', 'CONFLICT', { fieldErrors: { name: ['That name is already in use'] } });
}
