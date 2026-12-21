/**
 * Current-policy development seed: roles + permissions, administrator/staff,
 * stores, catalogue, and opening stock. Safe to re-run: natural-key records are
 * upserted and system-role grants are reconciled exactly to current permissions.
 * Run only with `npm run db:seed:dev`; this demo fixture seed is intentionally
 * disabled in production. The React server condition lets opening stock use the
 * canonical inventory-ledger writer.
 */
import { createHash, randomUUID } from 'node:crypto';

import { PrismaPg } from '@prisma/adapter-pg';
import { Prisma, PrismaClient } from '@prisma/client';
import { hashPassword } from 'better-auth/crypto';
import { config } from 'dotenv';
import { PERMISSIONS } from '../src/lib/permissions';

config({ path: '.env.local' });
config({ path: '.env' });
if (!process.argv.includes('--dev')) {
  throw new Error('Demo seed requires the explicit --dev mode; use npm run db:seed:prod for production bootstrap.');
}
if (process.env.NODE_ENV === 'production') {
  throw new Error('The demo seed is disabled in production.');
}
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is required to seed the development database.');
const protocol = new URL(url).protocol;
if (protocol !== 'postgres:' && protocol !== 'postgresql:') {
  throw new Error('The development seed requires a PostgreSQL DATABASE_URL.');
}
const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString: url,
    max: 5,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  }),
});

const DEC = (v: string | number) => v.toString();

async function synchronizeRolePermissions(roleId: string, keys: string[]) {
  const permissions = await prisma.permission.findMany({
    where: { key: { in: keys } },
    select: { id: true, key: true },
  });
  const found = new Set(permissions.map((permission) => permission.key));
  const missing = keys.filter((key) => !found.has(key));
  if (missing.length) throw new Error(`Cannot seed role ${roleId}; missing permission keys: ${missing.join(', ')}`);

  await prisma.$transaction(async (tx) => {
    await tx.rolePermission.deleteMany({ where: { roleId } });
    if (permissions.length) {
      await tx.rolePermission.createMany({
        data: permissions.map((permission) => ({ roleId, permissionId: permission.id })),
        skipDuplicates: true,
      });
    }
  });
}

async function main() {
  const { applyMovements } = await import('../src/features/inventory/application/movement.service');
  console.log('• permissions');
  for (const permission of PERMISSIONS) {
    await prisma.permission.upsert({
      where: { key: permission.key },
      create: { key: permission.key, label: permission.label, group: permission.group, adminOnly: permission.adminOnly },
      update: { label: permission.label, group: permission.group, adminOnly: permission.adminOnly },
    });
  }
  console.log('• roles');
  const adminRole = await prisma.role.upsert({
    where: { name: 'Administrator' },
    create: { name: 'Administrator', description: 'Full access to every module and store.', isSystem: true, isAdministrator: true },
    update: { description: 'Full access to every module and store.', isSystem: true, isAdministrator: true },
  });
  await synchronizeRolePermissions(adminRole.id, PERMISSIONS.map((permission) => permission.key));

  /*
   * Store Manager runs day-to-day operations. Two grants are deliberately not
   * seeded: overriding internal order status, and revealing raw courier webhook
   * bodies (customer data, credentials-adjacent transport detail). An
   * administrator can still grant the raw-data permission to a custom role.
   */
  const managerExcludedKeys = new Set<string>(['orders.status.override', 'courier.webhooks.raw']);
  const managerKeys = PERMISSIONS
    .filter((permission) => !permission.adminOnly && !managerExcludedKeys.has(permission.key))
    .map((permission) => permission.key);
  const rackPermissionKeys = [
    'inventory.racks.view', 'inventory.racks.manage', 'inventory.racks.in', 'inventory.racks.out', 'inventory.racks.transfer',
  ];
  const readyParcelPermissionKeys = [
    'inventory.ready_parcel.view', 'inventory.ready_parcel.start', 'inventory.ready_parcel.update',
    'inventory.ready_parcel.confirm', 'inventory.ready_parcel.discard',
  ];
  if (![...rackPermissionKeys, ...readyParcelPermissionKeys].every((key) => managerKeys.includes(key as (typeof managerKeys)[number]))) {
    throw new Error('Store Manager seed permissions must include current rack and Ready Parcel capabilities.');
  }
  const managerRole = await prisma.role.upsert({
    where: { name: 'Store Manager' },
    create: { name: 'Store Manager', description: 'Runs day-to-day store operations without administrator overrides.', isSystem: true },
    update: { description: 'Runs day-to-day store operations without administrator overrides.', isSystem: true, isAdministrator: false },
  });
  await synchronizeRolePermissions(managerRole.id, managerKeys);

  // Order Staff correct the orders they take, so they hold orders.edit (spec
  // 7.7). Dispatch and courier outcomes use the current granular permissions;
  // physical return disposition stays separately controlled by returns.outcome.
  const staffKeys = [
    'products.view', 'inventory.view', 'orders.view', 'orders.edit', 'orders.confirm',
    'orders.courier', 'orders.mark_dispatched', 'returns.delivery_result', 'returns.process',
    'customers.view', 'transfers.view',
  ];
  const staffRole = await prisma.role.upsert({
    where: { name: 'Order Staff' },
    create: { name: 'Order Staff', description: 'Processes orders, courier results, and dispatch handovers.', isSystem: true },
    update: { description: 'Processes orders, courier results, and dispatch handovers.', isSystem: true, isAdministrator: false },
  });
  await synchronizeRolePermissions(staffRole.id, staffKeys);

  console.log('• stores');
  const mainStore = await prisma.store.upsert({
    where: { code: 'MAIN' },
    create: { name: 'Main Showroom', code: 'MAIN', type: 'STORE', address: 'Shop 12, Zaman Plaza, Satmatha, Bogura', phone: '01711000001' },
    update: {},
  });
  const outletStore = await prisma.store.upsert({
    where: { code: 'BOGURA2' },
    create: { name: 'Banani Outlet', code: 'BOGURA2', type: 'STORE', address: 'House 5, Road 3, Banani, Dhaka', phone: '01711000002' },
    update: {},
  });
  const warehouse = await prisma.store.upsert({
    where: { code: 'WH1' },
    create: { name: 'Central Warehouse', code: 'WH1', type: 'WAREHOUSE', address: 'Konabari, Gazipur', phone: '01711000003' },
    update: {},
  });
  const stores = [mainStore, outletStore, warehouse];

  console.log('• administrator');
  const email = 'admin@bms.local';
  const password = 'Admin@12345';
  const existing = await prisma.user.findUnique({ where: { email } });
  if (!existing) {
    const userId = randomUUID().replace(/-/g, '');
    await prisma.user.create({
      data: {
        id: userId,
        name: 'Ayesha Rahman',
        email,
        username: 'admin',
        roleId: adminRole.id,
        primaryStoreId: mainStore.id,
        mustChangePassword: true,
        accounts: {
          create: {
            accountId: userId,
            providerId: 'credential',
            password: await hashPassword(password),
          },
        },
        stores: { create: stores.map((s, i) => ({ storeId: s.id, isPrimary: i === 0 })) },
      },
    });
    console.log(`  created administrator ${email} / ${password}`);
  } else {
    await prisma.user.update({
      where: { id: existing.id },
      data: { roleId: adminRole.id, primaryStoreId: existing.primaryStoreId ?? mainStore.id },
    });
    await prisma.userStore.createMany({
      data: stores.map((store) => ({ userId: existing.id, storeId: store.id, isPrimary: store.id === (existing.primaryStoreId ?? mainStore.id) })),
      skipDuplicates: true,
    });
  }

  console.log('• employees');
  const staffUser = await prisma.user.findUnique({ where: { email: 'staff@bms.local' } });
  if (!staffUser) {
    const uid = crypto.randomUUID().replace(/-/g, '');
    await prisma.user.create({
      data: {
        id: uid,
        name: 'Rafiq Hassan',
        email: 'staff@bms.local',
        username: 'rafiq',
        roleId: staffRole.id,
        primaryStoreId: outletStore.id,
        accounts: { create: { accountId: uid, providerId: 'credential', password: await hashPassword('Staff@12345') } },
        stores: { create: [{ storeId: outletStore.id, isPrimary: true }, { storeId: mainStore.id, isPrimary: false }] },
      },
    });
  }
  const staffRecord = await prisma.user.findUnique({ where: { email: 'staff@bms.local' } });
  if (staffRecord) {
    await prisma.user.update({
      where: { id: staffRecord.id },
      data: { roleId: staffRole.id, primaryStoreId: staffRecord.primaryStoreId ?? outletStore.id },
    });
    await prisma.userStore.createMany({
      data: [outletStore, mainStore].map((store) => ({
        userId: staffRecord.id,
        storeId: store.id,
        isPrimary: store.id === (staffRecord.primaryStoreId ?? outletStore.id),
      })),
      skipDuplicates: true,
    });
    const employee = await prisma.employee.findFirst({ where: { userId: staffRecord.id } });
    if (!employee) {
      await prisma.employee.create({
        data: { name: 'Rafiq Hassan', email: 'rafiq@bms.local', phone: '01711000009', designation: 'Store Supervisor', joinDate: new Date('2024-02-01'), userId: staffRecord.id },
      });
    }
  }

  console.log('• catalogue settings');
  const footwear = await prisma.category.upsert({ where: { slug: 'footwear' }, create: { name: 'Footwear', slug: 'footwear' }, update: {} });
  const menShoes = await prisma.category.upsert({ where: { slug: 'footwear-men' }, create: { name: 'Men’s Shoes', slug: 'footwear-men', parentId: footwear.id }, update: {} });
  await prisma.category.upsert({ where: { slug: 'sneakers' }, create: { name: 'Sneakers', slug: 'sneakers', parentId: menShoes.id }, update: {} });
  const bags = await prisma.category.upsert({ where: { slug: 'bags' }, create: { name: 'Bags', slug: 'bags' }, update: {} });
  await prisma.category.upsert({ where: { slug: 'backpacks' }, create: { name: 'Backpacks', slug: 'backpacks', parentId: bags.id }, update: {} });
  const brands = ['Bata', 'Apex', 'Lotto', 'Sundora', 'Wildcraft'];
  for (const name of brands) {
    await prisma.brand.upsert({ where: { slug: name.toLowerCase() }, create: { name, slug: name.toLowerCase() }, update: {} });
  }
  // Colour values are photographed (so they can supply variant images); size is
  // not — the flag, not the attribute's position, decides that.
  const color = await prisma.attribute.upsert({
    where: { slug: 'color' },
    create: { name: 'Color', slug: 'color', position: 1, supportsImages: true },
    update: { supportsImages: true },
  });
  const size = await prisma.attribute.upsert({ where: { slug: 'size' }, create: { name: 'Size', slug: 'size', position: 2 }, update: {} });
  for (const [i, value] of ['Black', 'White', 'Navy', 'Tan'].entries()) {
    await prisma.attributeValue.upsert({ where: { attributeId_value: { attributeId: color.id, value } }, create: { attributeId: color.id, value, slug: value.toLowerCase(), position: i }, update: {} });
  }
  for (const [i, value] of ['39', '40', '41', '42', '43'].entries()) {
    await prisma.attributeValue.upsert({ where: { attributeId_value: { attributeId: size.id, value } }, create: { attributeId: size.id, value, slug: `size-${value}`, position: i }, update: {} });
  }

  console.log('• products');
  const bata = await prisma.brand.findUnique({ where: { slug: 'bata' } });
  const lotto = await prisma.brand.findUnique({ where: { slug: 'lotto' } });
  const wildcraft = await prisma.brand.findUnique({ where: { slug: 'wildcraft' } });
  const sneakers = await prisma.category.findUnique({ where: { slug: 'sneakers' } });
  const backpacks = await prisma.category.findUnique({ where: { slug: 'backpacks' } });

  // Regular product
  const canvas = await prisma.product.upsert({
    where: { slug: 'classic-canvas-casual-shoe' },
    create: {
      title: 'Classic Canvas Casual Shoe', slug: 'classic-canvas-casual-shoe', baseSku: 'REG-CANVAS-01', productType: 'REGULAR',
      categoryId: sneakers!.id, brandId: bata!.id, sellingPrice: DEC('1250.00'), discountPrice: DEC('1100.00'),
      status: 'ACTIVE', primaryImage: null, description: 'Everyday canvas sneaker with a cushioned insole.',
    },
    update: {},
  });
  const canvasItem = await prisma.stockItem.upsert({
    where: { sku: 'REG-CANVAS-01' },
    create: { sku: 'REG-CANVAS-01', productId: canvas.id, title: canvas.title, listPrice: canvas.sellingPrice, sellingPrice: canvas.discountPrice ?? canvas.sellingPrice, discountPrice: canvas.discountPrice, isActive: true },
    update: {},
  });

  // Variant product: Color × Size
  const runner = await prisma.product.upsert({
    where: { slug: 'speedline-running-shoe' },
    create: {
      title: 'Speedline Running Shoe', slug: 'speedline-running-shoe', baseSku: 'VAR-RUN-01', productType: 'VARIANT',
      categoryId: sneakers!.id, brandId: lotto!.id, sellingPrice: DEC('2500.00'), discountPrice: DEC('2299.00'),
      status: 'ACTIVE', description: 'Lightweight running shoe with breathable mesh.',
      shortDescription: 'Lightweight running shoe with breathable mesh.',
      attributes: { create: [{ attributeId: color.id, imagePriority: 0 }, { attributeId: size.id, imagePriority: 1 }] },
    },
    update: {},
  });
  for (const attributeId of [color.id, size.id]) {
    const pa = await prisma.productAttribute.upsert({
      where: { productId_attributeId: { productId: runner.id, attributeId } },
      create: { productId: runner.id, attributeId },
      update: {},
    });
    const values = await prisma.attributeValue.findMany({ where: { attributeId } });
    for (const value of values) {
      await prisma.productAttributeValue.upsert({
        where: { productAttributeId_attributeValueId: { productAttributeId: pa.id, attributeValueId: value.id } },
        create: { productAttributeId: pa.id, attributeValueId: value.id },
        update: {},
      });
    }
  }
  const colors = await prisma.attributeValue.findMany({ where: { attributeId: color.id } });
  const sizes = await prisma.attributeValue.findMany({ where: { attributeId: size.id }, orderBy: { position: 'asc' } });
  let variantIndex = 0;
  for (const c of colors.slice(0, 3)) {
    for (const s of sizes.slice(0, 4)) {
      variantIndex += 1;
      const sku = `VAR-RUN-01-${c.slug.toUpperCase()}-${s.value}`;
      const variant = await prisma.productVariant.upsert({
        where: { sku },
        create: {
          productId: runner.id, sku, label: `${c.value} / ${s.value}`, isActive: true, position: variantIndex,
          attributes: { create: [{ attributeId: color.id, attributeValueId: c.id }, { attributeId: size.id, attributeValueId: s.id }] },
        },
        update: {},
      });
      await prisma.stockItem.upsert({
        where: { sku },
        // The stock item is the one authoritative place a current cost lives.
        create: { sku, productId: runner.id, variantId: variant.id, title: runner.title, variantLabel: variant.label, listPrice: runner.sellingPrice, sellingPrice: runner.discountPrice ?? runner.sellingPrice, discountPrice: runner.discountPrice, currentCost: DEC(1500 + variantIndex * 10), isActive: true },
        update: {},
      });
    }
  }

  // A bag (Regular)
  const backpack = await prisma.product.upsert({
    where: { slug: 'trek-30l-backpack' },
    create: {
      title: 'Trek 30L Backpack', slug: 'trek-30l-backpack', baseSku: 'REG-TREK-30', productType: 'REGULAR', categoryId: backpacks!.id, brandId: wildcraft!.id,
      sellingPrice: DEC('3200.00'), status: 'ACTIVE', description: 'Water-resistant 30L trekking backpack.',
    },
    update: {},
  });
  const trekItem = await prisma.stockItem.upsert({
    where: { sku: 'REG-TREK-30' },
    create: { sku: 'REG-TREK-30', productId: backpack.id, title: backpack.title, listPrice: backpack.sellingPrice, sellingPrice: backpack.sellingPrice, isActive: true },
    update: {},
  });

  /*
   * Opening stock is an explicit, completed purchase receipt. The movement points
   * to that purchase's typed line FK and `applyMovements` is the only writer of
   * both the balance and its immutable ledger row. Seed quantities are created
   * once; this seed deliberately never infers or backfills missing history from
   * pre-existing balances or movements.
   */
  console.log('• stock');
  const allItems = await prisma.stockItem.findMany({
    select: { id: true, sku: true, title: true, currentCost: true },
  });
  for (const store of stores) {
    const qty = store.id === mainStore.id ? 25 : store.id === outletStore.id ? 10 : 40;
    for (const item of allItems) {
      const digest = createHash('sha256').update(`${store.id}:${item.id}`).digest('hex').slice(0, 20);
      const purchaseCode = `SEED-${digest}`;
      const existing = await prisma.purchase.findUnique({
        where: { code: purchaseCode },
        select: { id: true, lines: { where: { stockItemId: item.id }, select: { id: true } } },
      });
      if (existing) {
        const line = existing.lines[0];
        if (!line) throw new Error(`Seed purchase ${purchaseCode} is missing its item line.`);
        const movement = await prisma.inventoryMovement.findFirst({
          where: { referenceType: 'PURCHASE', referenceId: existing.id, purchaseLineId: line.id },
          select: { id: true },
        });
        if (!movement) {
          throw new Error(`Seed purchase ${purchaseCode} has no ledger movement. Refusing to backfill history; reset the development database deliberately.`);
        }
        continue;
      }

      const [balanceCount, movementCount] = await Promise.all([
        prisma.inventoryBalance.count({ where: { stockItemId: item.id, storeId: store.id } }),
        prisma.inventoryMovement.count({
          where: { stockItemId: item.id, OR: [{ sourceStoreId: store.id }, { destinationStoreId: store.id }] },
        }),
      ]);
      if (balanceCount > 0 || movementCount > 0) {
        throw new Error(`Existing stock for ${item.sku} at ${store.name} has no seed opening document. Refusing to backfill history; reset the development database deliberately.`);
      }

      await prisma.$transaction(async (tx) => {
        const now = new Date();
        const unitCost = item.currentCost ?? new Prisma.Decimal(0);
        const purchase = await tx.purchase.create({
          data: {
            code: purchaseCode,
            status: 'COMPLETE',
            storeId: store.id,
            purchaseDate: now,
            vendorName: 'Opening stock',
            note: 'Development seed opening stock',
            createdByName: 'System seed',
            completedAt: now,
            completedByName: 'System seed',
            lines: {
              create: {
                stockItemId: item.id,
                orderedQuantity: qty,
                receivedQuantity: qty,
                unitCost,
                snapshotTitle: item.title,
                snapshotSku: item.sku,
                position: 0,
              },
            },
          },
          select: { id: true, code: true, lines: { select: { id: true } } },
        });
        const line = purchase.lines[0]!;
        await tx.purchaseReceipt.create({
          data: {
            code: `SEEDR-${digest}`,
            purchaseId: purchase.id,
            storeId: store.id,
            receivedAt: now,
            note: 'Opening stock',
            receivedByName: 'System seed',
            lines: {
              create: {
                purchaseLineId: line.id,
                stockItemId: item.id,
                quantity: qty,
                unitCost,
                lineTotal: unitCost.mul(qty),
                snapshotTitle: item.title,
                snapshotSku: item.sku,
              },
            },
          },
        });
        await applyMovements(tx, [{
          stockItemId: item.id,
          sourceBucket: 'NULL',
          destinationBucket: 'AVAILABLE',
          sourceStoreId: null,
          destinationStoreId: store.id,
          quantity: qty,
          type: 'PURCHASE_RECEIPT',
          referenceType: 'PURCHASE',
          referenceId: purchase.id,
          referenceNumber: purchase.code,
          purchaseLineId: line.id,
          idempotencyKey: `seed-opening-${digest}`,
          reason: 'Opening stock receipt (seed)',
        }], { isSystem: true, actorName: 'System seed', referenceLabel: purchase.code });
      });
    }
  }
  void canvasItem;
  void trekItem;

  console.log('• customers');
  const customer = await prisma.customer.upsert({
    where: { code: 'CUS-000001' },
    create: {
      code: 'CUS-000001', name: 'Tanvir Ahmed', primaryPhone: '01711223344', altPhone: '01811223344',
      addresses: { create: [{ label: 'Home', addressLine: 'House 22, Road 8, Sector 4', district: 'Dhaka', upazila: 'Uttara', isDefault: true }] },
    },
    update: {},
  });
  await prisma.customer.upsert({
    where: { code: 'CUS-000002' },
    create: { code: 'CUS-000002', name: 'Nusrat Jahan', primaryPhone: '01999887766', addresses: { create: [{ label: 'Office', addressLine: 'Level 5, Anwar Tower, Shaheb Bazar', district: 'Rajshahi', isDefault: true }] } },
    update: {},
  });
  void customer;

  console.log('• settings');
  await prisma.documentSequence.upsert({ where: { id: 'CUS' }, create: { id: 'CUS', current: 2 }, update: {} });
  await prisma.appSetting.upsert({
    where: { key: 'general' },
    create: { key: 'general', value: { businessName: 'Shoes & Bags BD', phone: '01700000000', address: 'Satmatha, Bogura, Bangladesh', email: 'hello@shoesbags.local' } },
    update: {},
  });
  await prisma.appSetting.upsert({
    where: { key: 'inventory' },
    create: { key: 'inventory', value: { lowStockThreshold: 5, adjustmentReasons: ['Stock count correction', 'Lost', 'Found', 'Sample or gift', 'Write-off damaged', 'Other'] } },
    update: {},
  });
  await prisma.appSetting.upsert({
    where: { key: 'finance' },
    create: { key: 'finance', value: { orderAttentionHours: 24, refundMethods: ['Cash', 'bKash', 'Nagad', 'Bank transfer', 'Other'], refundReasons: ['Returned item', 'Price adjustment', 'Exchange settlement', 'Other'], defaultDeliveryCharge: '80.00' } },
    update: {},
  });

  console.log('• courier accounts');
  await prisma.courierAccount.upsert({
    where: { provider: 'steadfast' },
    create: { provider: 'steadfast', isActive: false, isDefault: true, baseUrl: 'https://portal.packzy.com/api/v1' },
    update: {},
  });

  console.log('Seed complete. Sign in with admin@bms.local / Admin@12345');
}

main()
  .catch((error) => {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2021') {
      console.error('The PostgreSQL schema is missing. Run `npm run db:migrate` first, then rerun `npm run db:seed:dev`.');
    }
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
