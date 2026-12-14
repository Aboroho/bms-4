/**
 * Development-only seed: sample vendors, products, variants, stores, customers
 * and stock so a fresh install has something to work with.
 *
 * Run it after the production seed:  npm run db:seed:dev
 * It is never referenced by the deployment guide and must not be run in
 * production.
 */
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

if (process.env.NODE_ENV === 'production') {
  console.error('seed-dev.ts is a development helper and refuses to run with NODE_ENV=production.');
  process.exit(1);
}

const url = process.env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL is required.');
  process.exit(1);
}
const parsed = new URL(url);
const prisma = new PrismaClient({
  adapter: new PrismaMariaDb({
    host: parsed.hostname,
    port: parsed.port ? Number(parsed.port) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
    connectionLimit: 5,
  }),
});

const DEC = (value: string | number) => value.toString();

async function main() {
  console.log('• stores');
  const mainStore = await prisma.store.upsert({
    where: { code: 'MAIN' },
    create: { name: 'Main Showroom', code: 'MAIN', type: 'STORE', address: 'Satmatha, Bogura', phone: '01711000001' },
    update: {},
  });
  const outlet = await prisma.store.upsert({
    where: { code: 'OUTLET' },
    create: { name: 'City Outlet', code: 'OUTLET', type: 'STORE', address: 'Shaheb Bazar, Rajshahi', phone: '01711000002' },
    update: {},
  });

  console.log('• system actor + users');
  const adminRole = await prisma.role.findUnique({ where: { name: 'Administrator' } });
  const staffRole = await prisma.role.findUnique({ where: { name: 'Order Staff' } });
  if (!adminRole || !staffRole) throw new Error('Run the production seed (npm run db:seed) first.');

  const staffEmail = 'staff@test.local';
  const existingStaff = await prisma.user.findUnique({ where: { email: staffEmail } });
  if (!existingStaff) {
    const { hashPassword } = await import('better-auth/crypto');
    const id = crypto.randomUUID();
    await prisma.user.create({
      data: {
        id,
        name: 'Rafiq Hasan',
        email: staffEmail,
        username: 'rafiq',
        roleId: staffRole.id,
        primaryStoreId: mainStore.id,
        emailVerified: true,
        accounts: { create: { accountId: id, providerId: 'credential', password: await hashPassword('StaffPass123!') } },
        stores: { create: [{ storeId: mainStore.id, isPrimary: true }, { storeId: outlet.id }] },
      },
    });
  }

  console.log('• catalogue settings');
  const footwear = await prisma.category.upsert({ where: { slug: 'footwear' }, create: { name: 'Footwear', slug: 'footwear' }, update: {} });
  const bags = await prisma.category.upsert({ where: { slug: 'bags' }, create: { name: 'Bags', slug: 'bags' }, update: {} });
  const sneakers = await prisma.category.upsert({
    where: { slug: 'sneakers' },
    create: { name: 'Sneakers', slug: 'sneakers', parentId: footwear.id },
    update: {},
  });
  for (const [name, slug] of [
    ['Bata', 'bata'],
    ['Apex', 'apex'],
    ['Lotto', 'lotto'],
    ['Wildcraft', 'wildcraft'],
  ]) {
    await prisma.brand.upsert({ where: { slug }, create: { name, slug }, update: {} });
  }
  const color = await prisma.attribute.upsert({ where: { slug: 'color' }, create: { name: 'Color', slug: 'color', position: 1 }, update: {} });
  const size = await prisma.attribute.upsert({ where: { slug: 'size' }, create: { name: 'Size', slug: 'size', position: 2 }, update: {} });
  const colors: Array<{ id: string; value: string; slug: string }> = [];
  for (const [index, value] of ['Black', 'White', 'Navy'].entries()) {
    colors.push(
      await prisma.attributeValue.upsert({
        where: { attributeId_value: { attributeId: color.id, value } },
        create: { attributeId: color.id, value, slug: value.toLowerCase(), position: index },
        update: {},
      }),
    );
  }
  const sizes: Array<{ id: string; value: string; slug: string }> = [];
  for (const [index, value] of ['39', '40', '41', '42'].entries()) {
    sizes.push(
      await prisma.attributeValue.upsert({
        where: { attributeId_value: { attributeId: size.id, value } },
        create: { attributeId: size.id, value, slug: `size-${value}`, position: index },
        update: {},
      }),
    );
  }

  console.log('• vendors');
  const vendor = await prisma.vendor.upsert({
    where: { code: 'VEN-001' },
    create: { code: 'VEN-001', name: 'Apex Footwear Ltd', contactPerson: 'Kamal Uddin', phone: '01811000111' },
    update: {},
  });
  await prisma.vendor.upsert({
    where: { code: 'VEN-002' },
    create: { code: 'VEN-002', name: 'Wildcraft BD', contactPerson: 'Farzana Akter', phone: '01811000222' },
    update: {},
  });

  console.log('• products');
  const bata = await prisma.brand.findUnique({ where: { slug: 'bata' } });
  const lotto = await prisma.brand.findUnique({ where: { slug: 'lotto' } });
  const wildcraft = await prisma.brand.findUnique({ where: { slug: 'wildcraft' } });

  const canvas = await prisma.product.upsert({
    where: { slug: 'classic-canvas-shoe' },
    create: {
      title: 'Classic Canvas Shoe',
      slug: 'classic-canvas-shoe',
      baseSku: 'REG-CANVAS',
      productType: 'REGULAR',
      categoryId: sneakers.id,
      brandId: bata?.id ?? null,
      sellingPrice: DEC('1250.00'),
      discountPrice: DEC('1100.00'),
      status: 'ACTIVE',
    },
    update: {},
  });
  const canvasVariant = await prisma.productVariant.upsert({
    where: { sku: 'REG-CANVAS' },
    create: {
      productId: canvas.id,
      sku: 'REG-CANVAS',
      label: 'Default',
      purchaseCost: DEC('750.00'),
      sellingPrice: DEC('1250.00'),
      discountPrice: DEC('1100.00'),
    },
    update: {},
  });

  const runner = await prisma.product.upsert({
    where: { slug: 'speedline-runner' },
    create: {
      title: 'Speedline Runner',
      slug: 'speedline-runner',
      baseSku: 'VAR-RUNNER',
      productType: 'VARIANT',
      categoryId: sneakers.id,
      brandId: lotto?.id ?? null,
      sellingPrice: DEC('2500.00'),
      status: 'ACTIVE',
      attributes: { create: [{ attributeId: color.id }, { attributeId: size.id }] },
    },
    update: {},
  });
  for (const attributeId of [color.id, size.id]) {
    const productAttribute = await prisma.productAttribute.upsert({
      where: { productId_attributeId: { productId: runner.id, attributeId } },
      create: { productId: runner.id, attributeId },
      update: {},
    });
    const values = await prisma.attributeValue.findMany({ where: { attributeId } });
    for (const value of values) {
      await prisma.productAttributeValue.upsert({
        where: { productAttributeId_attributeValueId: { productAttributeId: productAttribute.id, attributeValueId: value.id } },
        create: { productAttributeId: productAttribute.id, attributeValueId: value.id },
        update: {},
      });
    }
  }
  let position = 0;
  const runnerVariants: Array<{ id: string; sku: string }> = [];
  for (const colorValue of colors) {
    for (const sizeValue of sizes) {
      position += 1;
      const sku = `VAR-RUNNER-${colorValue.slug.toUpperCase()}-${sizeValue.value}`;
      const variant = await prisma.productVariant.upsert({
        where: { sku },
        create: {
          productId: runner.id,
          sku,
          label: `${colorValue.value} / ${sizeValue.value}`,
          purchaseCost: DEC(1500 + position * 25),
          sellingPrice: DEC('2500.00'),
          position,
          attributes: {
            create: [
              { attributeId: color.id, attributeValueId: colorValue.id },
              { attributeId: size.id, attributeValueId: sizeValue.id },
            ],
          },
        },
        update: {},
      });
      runnerVariants.push({ id: variant.id, sku: variant.sku });
    }
  }

  const backpack = await prisma.product.upsert({
    where: { slug: 'trek-backpack' },
    create: {
      title: 'Trek 30L Backpack',
      slug: 'trek-backpack',
      baseSku: 'REG-TREK30',
      productType: 'REGULAR',
      categoryId: bags.id,
      brandId: wildcraft?.id ?? null,
      sellingPrice: DEC('3200.00'),
      status: 'ACTIVE',
    },
    update: {},
  });
  const backpackVariant = await prisma.productVariant.upsert({
    where: { sku: 'REG-TREK30' },
    create: { productId: backpack.id, sku: 'REG-TREK30', label: 'Default', purchaseCost: DEC('2100.00'), sellingPrice: DEC('3200.00') },
    update: {},
  });

  console.log('• opening stock (inventory movements, not bare balances)');
  const { postMovements } = await import('../src/features/inventory/movement-service');
  const { prisma: db } = await import('../src/lib/db');
  const actor = { id: 'system', name: 'System', isSystem: true };
  for (const variant of [canvasVariant, backpackVariant, ...runnerVariants.map((entry) => ({ id: entry.id }))]) {
    const existing = await db.storeBalance.findFirst({ where: { variantId: variant.id, bucket: 'ON_HAND' } });
    if (existing) continue;
    const quantity = 10 + Math.floor(Math.random() * 15);
    await db.$transaction(async (tx) => {
      await postMovements(
        tx,
        [
          {
            variantId: variant.id,
            from: { bucket: 'NULL', storeId: null },
            to: { bucket: 'ON_HAND', storeId: mainStore.id },
            quantity,
            referenceType: 'ADJUSTMENT',
            referenceId: 'seed-dev',
            referenceNumber: 'SEED',
            reason: 'Development seed opening stock',
          },
        ],
        actor,
      );
    });
  }

  console.log('• customers');
  await prisma.customer.upsert({
    where: { code: 'CUS-000001' },
    create: {
      code: 'CUS-000001',
      name: 'Tanvir Ahmed',
      primaryPhone: '01711223344',
      addresses: { create: [{ label: 'Home', addressLine: 'House 22, Road 8, Sector 4', district: 'Dhaka', upazila: 'Uttara', isDefault: true }] },
    },
    update: {},
  });
  await prisma.customer.upsert({
    where: { code: 'CUS-000002' },
    create: {
      code: 'CUS-000002',
      name: 'Nusrat Jahan',
      primaryPhone: '01999887766',
      addresses: { create: [{ label: 'Office', addressLine: 'Anwar Tower, Shaheb Bazar', district: 'Rajshahi', isDefault: true }] },
    },
    update: {},
  });
  await prisma.documentSequence.upsert({ where: { id: 'CUS' }, create: { id: 'CUS', current: 2 }, update: {} });

  void vendor;
  console.log('Development seed complete. Staff login: staff@test.local / StaffPass123!');
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    const { prisma: appPrisma } = await import('../src/lib/db');
    await appPrisma.$disconnect();
    // The app client keeps a pool open; nothing is left to write.
    setTimeout(() => process.exit(process.exitCode ?? 0), 50);
  });
