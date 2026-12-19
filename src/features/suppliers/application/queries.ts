import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';

/**
 * Suppliers are a standing directory that purchases point at. Every purchase
 * also stores its own snapshot of the supplier name and contact details, so
 * editing or archiving a supplier never rewrites the history of a purchase
 * (spec 5.6).
 */
export type SupplierRow = {
  id: string;
  code: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  note: string | null;
  isActive: boolean;
  purchaseCount: number;
};

export async function listSuppliers(params: { q?: string; status?: 'ALL' | 'ACTIVE' | 'ARCHIVED' }): Promise<SupplierRow[]> {
  const q = params.q?.trim();
  const status = params.status ?? 'ALL';
  const rows = await prisma.supplier.findMany({
    where: {
      ...(status === 'ACTIVE' ? { isActive: true } : {}),
      ...(status === 'ARCHIVED' ? { isActive: false } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { contactPerson: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      code: true,
      name: true,
      contactPerson: true,
      phone: true,
      email: true,
      address: true,
      note: true,
      isActive: true,
      _count: { select: { purchases: true } },
    },
  });
  return rows.map(({ _count, ...row }) => ({ ...row, purchaseCount: _count.purchases }));
}

/** Active suppliers only — what a purchase form is allowed to pick. */
export async function activeSupplierOptions(): Promise<Array<{ id: string; name: string; contactPerson: string | null; phone: string | null }>> {
  return prisma.supplier.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, contactPerson: true, phone: true },
  });
}

export async function getSupplier(id: string) {
  const supplier = await prisma.supplier.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      name: true,
      contactPerson: true,
      phone: true,
      email: true,
      address: true,
      note: true,
      isActive: true,
      createdAt: true,
      purchases: {
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: { id: true, code: true, status: true, purchaseDate: true, declaredTotal: true },
      },
      _count: { select: { purchases: true } },
    },
  });
  if (!supplier) throw new NotFoundError('Supplier');
  const { _count, ...rest } = supplier;
  return { ...rest, purchaseCount: _count.purchases };
}
