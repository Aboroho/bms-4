import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createSupplier, deleteSupplier, getSupplier, listSuppliers, setSupplierActive, updateSupplier } from '@/features/suppliers/service';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;

beforeAll(() => {
  prisma = createTestClient();
});
afterAll(async () => {
  await prisma.$disconnect();
});
beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isAdministrator: true });
});

const input = () => ({
  name: unique('Supplier'),
  contactPerson: 'Karim Ahmed',
  phone: '01712345678',
  email: null,
  address: '14 Wholesale Lane',
  note: null,
  isActive: true,
});

describe('suppliers', () => {
  it('creates a supplier with a SUP code and lists it as active', async () => {
    const { id, code } = await createSupplier(admin, input());
    expect(code).toMatch(/^SUP-\d{6}$/);
    const rows = await listSuppliers({ status: 'ACTIVE' });
    expect(rows.map((row) => row.id)).toContain(id);
    expect(rows[0]?.purchaseCount).toBe(0);
  });

  it('accepts cleared optional contact fields as null', async () => {
    const { id } = await createSupplier(admin, {
      name: unique('Blank Supplier'),
      contactPerson: null,
      phone: null,
      email: null,
      address: null,
      note: null,
      isActive: true,
    });
    const supplier = await getSupplier(id);
    expect(supplier.contactPerson).toBeNull();
    expect(supplier.phone).toBeNull();
    expect(supplier.email).toBeNull();
  });

  it('rejects a duplicate name', async () => {
    const payload = input();
    await createSupplier(admin, payload);
    await expect(createSupplier(admin, payload)).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('updates a supplier without touching the name uniqueness of others', async () => {
    const first = await createSupplier(admin, input());
    const { id } = await createSupplier(admin, input());
    await updateSupplier(admin, { ...input(), id, name: unique('Renamed') });
    const supplier = await getSupplier(id);
    expect(supplier.name).toMatch(/^Renamed/);
    expect(first.id).not.toBe(id);
  });

  it('archives and restores a supplier', async () => {
    const { id } = await createSupplier(admin, input());
    await setSupplierActive(admin, { id, isActive: false });
    expect((await getSupplier(id)).isActive).toBe(false);
    expect((await listSuppliers({ status: 'ACTIVE' })).some((row) => row.id === id)).toBe(false);
    await setSupplierActive(admin, { id, isActive: true });
    expect((await listSuppliers({ status: 'ACTIVE' })).some((row) => row.id === id)).toBe(true);
  });

  it('refuses to delete a supplier that has purchase history', async () => {
    const { id } = await createSupplier(admin, input());
    await prisma.purchase.create({
      data: {
        code: unique('PUR').toUpperCase(),
        storeId: (await prisma.store.create({ data: { code: unique('ST'), name: unique('Store') } })).id,
        purchaseDate: new Date(),
        supplierId: id,
        supplierName: 'Snapshot name',
      },
    });
    await expect(deleteSupplier(admin, { id })).rejects.toMatchObject({ code: 'CONFLICT' });
    // The supplier itself is untouched and still listed.
    expect((await getSupplier(id)).purchaseCount).toBe(1);
  });

  it('deletes a supplier that has no purchase history', async () => {
    const { id } = await createSupplier(admin, input());
    await deleteSupplier(admin, { id });
    await expect(getSupplier(id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});
