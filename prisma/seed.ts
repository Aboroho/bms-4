import "dotenv/config";

import { createHash } from "node:crypto";
import Decimal from "decimal.js";
import { PrismaClient } from "@prisma/client";
import { PrismaMariaDb } from "@prisma/adapter-mariadb";
import { hashPassword } from "better-auth/crypto";
import { PERMISSIONS } from "../src/lib/permissions/keys";

function databaseOptions(databaseUrl: string) {
  const url = new URL(databaseUrl);
  const database = decodeURIComponent(url.pathname.replace(/^\//, ""));
  if (!database) throw new Error("DATABASE_URL must include a database name.");
  return {
    host: url.hostname || "127.0.0.1",
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username || "root"),
    password: decodeURIComponent(url.password || ""),
    database,
    connectionLimit: Number(url.searchParams.get("connection_limit") || 5),
    connectTimeout: Number(url.searchParams.get("connect_timeout") || 5000),
  };
}

function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function daysAgo(now: Date, days: number): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

type DemoVariantSeed = {
  id: string;
  sku: string;
  label: string;
  color: string;
  size: string;
  stock: number;
};

type DemoProductSeed = {
  id: string;
  slug: string;
  baseSku: string;
  title: string;
  description: string;
  categorySlug: string;
  sellingPrice: string;
  currentCost: string;
  variants: DemoVariantSeed[];
};

const DEMO_PRODUCTS: DemoProductSeed[] = [
  {
    id: "seed-demo-product-runner",
    slug: "seed-demo-classic-runner",
    baseSku: "DEMO-RUNNER",
    title: "Demo Classic Runner",
    description: "Sample footwear item for exploring the catalog, stock and order workflows.",
    categorySlug: "seed-demo-footwear",
    sellingPrice: "4500.00",
    currentCost: "2600.00",
    variants: [
      { id: "seed-demo-variant-runner-black-40", sku: "DEMO-RUNNER-BLK-40", label: "Black / EU 40", color: "Black", size: "40", stock: 8 },
      { id: "seed-demo-variant-runner-black-41", sku: "DEMO-RUNNER-BLK-41", label: "Black / EU 41", color: "Black", size: "41", stock: 8 },
      { id: "seed-demo-variant-runner-white-40", sku: "DEMO-RUNNER-WHT-40", label: "White / EU 40", color: "White", size: "40", stock: 8 },
      { id: "seed-demo-variant-runner-white-41", sku: "DEMO-RUNNER-WHT-41", label: "White / EU 41", color: "White", size: "41", stock: 8 },
    ],
  },
  {
    id: "seed-demo-product-crossbody",
    slug: "seed-demo-crossbody-bag",
    baseSku: "DEMO-CROSSBODY",
    title: "Demo Crossbody Bag",
    description: "Sample bag item for exploring catalog and purchasing workflows.",
    categorySlug: "seed-demo-bags",
    sellingPrice: "3200.00",
    currentCost: "1800.00",
    variants: [
      { id: "seed-demo-variant-crossbody-black", sku: "DEMO-CROSSBODY-BLK-OS", label: "Black / One Size", color: "Black", size: "One Size", stock: 5 },
      { id: "seed-demo-variant-crossbody-tan", sku: "DEMO-CROSSBODY-TAN-OS", label: "Tan / One Size", color: "Tan", size: "One Size", stock: 5 },
    ],
  },
  {
    id: "seed-demo-product-wallet",
    slug: "seed-demo-everyday-wallet",
    baseSku: "DEMO-WALLET",
    title: "Demo Everyday Wallet",
    description: "Sample accessory item for exploring stock and sales reports.",
    categorySlug: "seed-demo-bags",
    sellingPrice: "1800.00",
    currentCost: "900.00",
    variants: [
      { id: "seed-demo-variant-wallet-black", sku: "DEMO-WALLET-BLK-OS", label: "Black / One Size", color: "Black", size: "One Size", stock: 8 },
      { id: "seed-demo-variant-wallet-tan", sku: "DEMO-WALLET-TAN-OS", label: "Tan / One Size", color: "Tan", size: "One Size", stock: 8 },
    ],
  },
];

type DemoCustomerSeed = {
  id: string;
  addressId: string;
  name: string;
  phone: string;
  addressLine: string;
  district: string;
  area: string;
};

const DEMO_CUSTOMERS: DemoCustomerSeed[] = [
  { id: "seed-demo-customer-01", addressId: "seed-demo-address-01", name: "Demo Customer 01", phone: "01300000001", addressLine: "1 Demo Road", district: "Dhaka", area: "Demo Area" },
  { id: "seed-demo-customer-02", addressId: "seed-demo-address-02", name: "Demo Customer 02", phone: "01300000002", addressLine: "2 Demo Road", district: "Rajshahi", area: "Demo Area" },
  { id: "seed-demo-customer-03", addressId: "seed-demo-address-03", name: "Demo Customer 03", phone: "01300000003", addressLine: "3 Demo Road", district: "Bogura", area: "Demo Area" },
];

type DemoOrderSeed = {
  id: string;
  slug: string;
  number: string;
  idempotencyKey: string;
  customerId: string;
  channel: "FACEBOOK" | "IN_STORE";
  status: "PENDING" | "READY_TO_DISPATCH" | "DISPATCHED" | "DELIVERED";
  daysAgo: number;
  deliveryCharge: string;
  lines: Array<{ sku: string; quantity: number }>;
};

const DEMO_ORDERS: DemoOrderSeed[] = [
  {
    id: "seed-demo-order-in-store",
    slug: "in-store",
    number: "ORD-DEMO-0001",
    idempotencyKey: "seed:demo:order:in-store:v1",
    customerId: "seed-demo-customer-03",
    channel: "IN_STORE",
    status: "DELIVERED",
    daysAgo: 3,
    deliveryCharge: "0.00",
    lines: [{ sku: "DEMO-RUNNER-BLK-40", quantity: 1 }],
  },
  {
    id: "seed-demo-order-pending",
    slug: "pending-online",
    number: "ORD-DEMO-0002",
    idempotencyKey: "seed:demo:order:pending:v1",
    customerId: "seed-demo-customer-01",
    channel: "FACEBOOK",
    status: "PENDING",
    daysAgo: 1,
    deliveryCharge: "150.00",
    lines: [
      { sku: "DEMO-CROSSBODY-TAN-OS", quantity: 1 },
      { sku: "DEMO-WALLET-BLK-OS", quantity: 1 },
    ],
  },
  {
    id: "seed-demo-order-ready",
    slug: "ready-to-dispatch",
    number: "ORD-DEMO-0003",
    idempotencyKey: "seed:demo:order:ready:v1",
    customerId: "seed-demo-customer-02",
    channel: "FACEBOOK",
    status: "READY_TO_DISPATCH",
    daysAgo: 2,
    deliveryCharge: "150.00",
    lines: [{ sku: "DEMO-RUNNER-WHT-41", quantity: 1 }],
  },
  {
    id: "seed-demo-order-dispatched",
    slug: "dispatched-online",
    number: "ORD-DEMO-0004",
    idempotencyKey: "seed:demo:order:dispatched:v1",
    customerId: "seed-demo-customer-01",
    channel: "FACEBOOK",
    status: "DISPATCHED",
    daysAgo: 5,
    deliveryCharge: "150.00",
    lines: [{ sku: "DEMO-CROSSBODY-BLK-OS", quantity: 1 }],
  },
];

type SeededVariant = DemoVariantSeed & {
  productId: string;
  productTitle: string;
  sellingPrice: string;
  currentCost: string;
};

type SeededBalance = { onHand: number; reserved: number; version: number };
type SeedMovement = {
  id: string;
  storeId: string;
  variantId: string;
  bucket: "ON_HAND" | "RESERVED";
  type: "PURCHASE_RECEIPT" | "RESERVATION" | "DISPATCH" | "RESERVATION_RELEASE";
  quantity: number;
  resultingBalance: number;
  referenceType: "PURCHASE_RECEIPT" | "ORDER";
  referenceId: string;
  reason: string;
  note: string;
  actorId: string;
  actorLabel: string;
  occurredAt: Date;
};

async function seedDemoData(prisma: PrismaClient, adminId: string, adminName: string): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const existingMarker = await tx.idempotencyKey.findUnique({ where: { key: "seed:demo:data:v1" }, select: { operation: true } });
    if (existingMarker) {
      if (existingMarker.operation !== "seed.demo.data") throw new Error("The demo seed marker key is already used by another operation.");
      return false;
    }

    const now = new Date();
    const store = await tx.store.upsert({
      where: { code: "DEMO-MAIN" },
      update: { name: "Seed Demo Main Store", type: "STORE", address: "Demo address; sample data only.", status: "ACTIVE" },
      create: { id: "seed-demo-store-main", code: "DEMO-MAIN", name: "Seed Demo Main Store", type: "STORE", address: "Demo address; sample data only.", status: "ACTIVE" },
      select: { id: true },
    });

    const footwear = await tx.category.upsert({
      where: { slug: "seed-demo-footwear" },
      update: { name: "Seed Demo Footwear", description: "Sample category created by the development seed.", status: "ACTIVE", parentId: null },
      create: { id: "seed-demo-category-footwear", slug: "seed-demo-footwear", name: "Seed Demo Footwear", description: "Sample category created by the development seed." },
      select: { id: true, slug: true },
    });
    const bags = await tx.category.upsert({
      where: { slug: "seed-demo-bags" },
      update: { name: "Seed Demo Bags & Accessories", description: "Sample category created by the development seed.", status: "ACTIVE", parentId: null },
      create: { id: "seed-demo-category-bags", slug: "seed-demo-bags", name: "Seed Demo Bags & Accessories", description: "Sample category created by the development seed." },
      select: { id: true, slug: true },
    });
    const categoryIds = new Map([[footwear.slug, footwear.id], [bags.slug, bags.id]]);
    const brand = await tx.brand.upsert({
      where: { name: "Seed Demo Essentials" },
      update: { status: "ACTIVE" },
      create: { id: "seed-demo-brand", name: "Seed Demo Essentials", status: "ACTIVE" },
      select: { id: true },
    });
    const colorAttribute = await tx.attribute.upsert({
      where: { code: "DEMO_COLOR" },
      update: { name: "Demo Color", status: "ACTIVE" },
      create: { id: "seed-demo-attribute-color", name: "Demo Color", code: "DEMO_COLOR", status: "ACTIVE" },
      select: { id: true },
    });
    const sizeAttribute = await tx.attribute.upsert({
      where: { code: "DEMO_SIZE" },
      update: { name: "Demo Size", status: "ACTIVE" },
      create: { id: "seed-demo-attribute-size", name: "Demo Size", code: "DEMO_SIZE", status: "ACTIVE" },
      select: { id: true },
    });

    const attributeValueIds = new Map<string, string>();
    for (const value of [
      { attributeId: colorAttribute.id, key: "color", value: "Black", code: "BLACK", sortOrder: 1, id: "seed-demo-color-black" },
      { attributeId: colorAttribute.id, key: "color", value: "White", code: "WHITE", sortOrder: 2, id: "seed-demo-color-white" },
      { attributeId: colorAttribute.id, key: "color", value: "Tan", code: "TAN", sortOrder: 3, id: "seed-demo-color-tan" },
      { attributeId: sizeAttribute.id, key: "size", value: "40", code: "EU40", sortOrder: 1, id: "seed-demo-size-40" },
      { attributeId: sizeAttribute.id, key: "size", value: "41", code: "EU41", sortOrder: 2, id: "seed-demo-size-41" },
      { attributeId: sizeAttribute.id, key: "size", value: "One Size", code: "ONESIZE", sortOrder: 3, id: "seed-demo-size-one-size" },
    ]) {
      const row = await tx.attributeValue.upsert({
        where: { attributeId_value: { attributeId: value.attributeId, value: value.value } },
        update: { code: value.code, sortOrder: value.sortOrder, status: "ACTIVE" },
        create: { id: value.id, attributeId: value.attributeId, value: value.value, code: value.code, sortOrder: value.sortOrder, status: "ACTIVE" },
        select: { id: true },
      });
      attributeValueIds.set(`${value.key}:${value.value}`, row.id);
    }

    const seededVariants = new Map<string, SeededVariant>();
    for (const productSeed of DEMO_PRODUCTS) {
      const categoryId = categoryIds.get(productSeed.categorySlug);
      if (!categoryId) throw new Error(`Missing demo category ${productSeed.categorySlug}.`);
      const product = await tx.product.upsert({
        where: { slug: productSeed.slug },
        update: {
          title: productSeed.title,
          baseSku: productSeed.baseSku,
          description: productSeed.description,
          categoryId,
          brandId: brand.id,
          sellingPrice: productSeed.sellingPrice,
          discountPrice: null,
          currentCost: productSeed.currentCost,
          primaryImageUrl: null,
          status: "ACTIVE",
          archivedAt: null,
        },
        create: {
          id: productSeed.id,
          title: productSeed.title,
          slug: productSeed.slug,
          baseSku: productSeed.baseSku,
          description: productSeed.description,
          categoryId,
          brandId: brand.id,
          sellingPrice: productSeed.sellingPrice,
          discountPrice: null,
          currentCost: productSeed.currentCost,
          status: "ACTIVE",
        },
        select: { id: true, title: true, sellingPrice: true, currentCost: true },
      });
      for (const attributeId of [colorAttribute.id, sizeAttribute.id]) {
        await tx.productAttribute.upsert({
          where: { productId_attributeId: { productId: product.id, attributeId } },
          update: {},
          create: { productId: product.id, attributeId },
        });
      }

      for (const variantSeed of productSeed.variants) {
        const variant = await tx.variant.upsert({
          where: { sku: variantSeed.sku },
          update: {
            productId: product.id,
            label: variantSeed.label,
            sellingPrice: null,
            discountPrice: null,
            costMode: "INHERIT",
            currentCost: null,
            imageUrl: null,
            status: "ACTIVE",
            archivedAt: null,
            lowStockThreshold: 2,
          },
          create: {
            id: variantSeed.id,
            productId: product.id,
            sku: variantSeed.sku,
            label: variantSeed.label,
            costMode: "INHERIT",
            status: "ACTIVE",
            lowStockThreshold: 2,
          },
          select: { id: true },
        });
        seededVariants.set(variantSeed.sku, {
          ...variantSeed,
          productId: product.id,
          productTitle: product.title,
          sellingPrice: product.sellingPrice.toString(),
          currentCost: product.currentCost?.toString() ?? productSeed.currentCost,
        });

        for (const [key, value] of [["color", variantSeed.color], ["size", variantSeed.size]] as const) {
          const attributeValueId = attributeValueIds.get(`${key}:${value}`);
          if (!attributeValueId) throw new Error(`Missing demo ${key} value ${value}.`);
          await tx.variantAttributeValue.upsert({
            where: { variantId_attributeValueId: { variantId: variant.id, attributeValueId } },
            update: {},
            create: { variantId: variant.id, attributeValueId },
          });
        }
      }
      const catalogVariants = await tx.variant.findMany({ where: { productId: product.id }, select: { id: true, sku: true } });
      await tx.catalogSku.deleteMany({ where: { productId: product.id } });
      const baseVariant = catalogVariants.find((variant) => variant.sku.toUpperCase() === productSeed.baseSku.toUpperCase());
      await tx.catalogSku.create({ data: { sku: productSeed.baseSku.toUpperCase(), productId: product.id, ...(baseVariant ? { variantId: baseVariant.id } : {}) } });
      for (const variant of catalogVariants) {
        if (variant.sku.toUpperCase() === productSeed.baseSku.toUpperCase()) continue;
        await tx.catalogSku.create({ data: { sku: variant.sku.toUpperCase(), productId: product.id, variantId: variant.id } });
      }
    }

    const supplier = await tx.supplier.upsert({
      where: { id: "seed-demo-supplier" },
      update: { name: "Seed Demo Wholesale Supply", contactPerson: "Demo Purchasing Contact", phone: null, email: "supplier@example.test", address: "Demo supplier address; sample data only.", note: "Seeded supplier; no real purchasing relationship.", status: "ACTIVE" },
      create: { id: "seed-demo-supplier", name: "Seed Demo Wholesale Supply", contactPerson: "Demo Purchasing Contact", email: "supplier@example.test", address: "Demo supplier address; sample data only.", note: "Seeded supplier; no real purchasing relationship.", status: "ACTIVE" },
      select: { id: true, name: true, phone: true },
    });
    const purchaseKey = "seed:demo:purchase:v1";
    const purchase = await tx.purchase.upsert({
      where: { idempotencyKey: purchaseKey },
      update: {
        number: "PUR-DEMO-0001",
        supplierId: supplier.id,
        supplierNameSnapshot: supplier.name,
        supplierPhoneSnapshot: supplier.phone,
        storeId: store.id,
        purchasedAt: daysAgo(now, 20),
        invoiceNumber: "DEMO-INVOICE-0001",
        note: "Demo seed purchase; not a live transaction.",
        status: "RECEIVED",
        createdById: adminId,
        version: 1,
      },
      create: {
        id: "seed-demo-purchase-01",
        number: "PUR-DEMO-0001",
        supplierId: supplier.id,
        supplierNameSnapshot: supplier.name,
        supplierPhoneSnapshot: supplier.phone,
        storeId: store.id,
        purchasedAt: daysAgo(now, 20),
        invoiceNumber: "DEMO-INVOICE-0001",
        note: "Demo seed purchase; not a live transaction.",
        status: "RECEIVED",
        idempotencyKey: purchaseKey,
        createdById: adminId,
      },
      select: { id: true },
    });
    const receiptKey = "seed:demo:purchase-receipt:v1";
    const receivedAt = daysAgo(now, 19);
    const purchaseLines = new Map<string, { id: string; variantId: string; quantity: number; unitCost: string }>();
    for (const productSeed of DEMO_PRODUCTS) {
      for (const variantSeed of productSeed.variants) {
        const variant = seededVariants.get(variantSeed.sku);
        if (!variant) throw new Error(`Missing seeded variant ${variantSeed.sku}.`);
        const purchaseLine = await tx.purchaseLine.upsert({
          where: { purchaseId_variantId: { purchaseId: purchase.id, variantId: variant.id } },
          update: {
            productId: variant.productId,
            productTitle: variant.productTitle,
            variantLabel: variant.label,
            sku: variant.sku,
            quantityOrdered: variant.stock,
            quantityReceived: variant.stock,
            plannedUnitCost: variant.currentCost,
          },
          create: {
            id: `seed-demo-purchase-line-${variant.sku.toLowerCase()}`,
            purchaseId: purchase.id,
            productId: variant.productId,
            variantId: variant.id,
            productTitle: variant.productTitle,
            variantLabel: variant.label,
            sku: variant.sku,
            quantityOrdered: variant.stock,
            quantityReceived: variant.stock,
            plannedUnitCost: variant.currentCost,
          },
          select: { id: true },
        });
        purchaseLines.set(variant.sku, { id: purchaseLine.id, variantId: variant.id, quantity: variant.stock, unitCost: variant.currentCost });
      }
    }
    const purchaseReceiptHash = fingerprint({ seed: "demo-purchase-receipt-v1", purchaseId: purchase.id, quantities: [...purchaseLines.entries()] });
    const receipt = await tx.purchaseReceipt.upsert({
      where: { idempotencyKey: receiptKey },
      update: { purchaseId: purchase.id, storeId: store.id, receivedAt, note: "Demo seed stock receipt; not a live transaction.", receiverId: adminId, requestHash: purchaseReceiptHash },
      create: { id: "seed-demo-purchase-receipt-01", purchaseId: purchase.id, storeId: store.id, receivedAt, note: "Demo seed stock receipt; not a live transaction.", receiverId: adminId, idempotencyKey: receiptKey, requestHash: purchaseReceiptHash },
      select: { id: true },
    });
    for (const [sku, line] of purchaseLines) {
      const receiptLineId = `seed-demo-receipt-line-${sku.toLowerCase()}`;
      const lineTotal = new Decimal(line.unitCost).mul(line.quantity).toFixed(2);
      await tx.purchaseReceiptLine.upsert({
        where: { id: receiptLineId },
        update: { receiptId: receipt.id, purchaseLineId: line.id, variantId: line.variantId, quantity: line.quantity, actualUnitCost: line.unitCost, lineTotal },
        create: { id: receiptLineId, receiptId: receipt.id, purchaseLineId: line.id, variantId: line.variantId, quantity: line.quantity, actualUnitCost: line.unitCost, lineTotal },
      });
    }
    await tx.idempotencyKey.upsert({
      where: { key: purchaseKey },
      update: { operation: "purchase.create", actorId: adminId, requestHash: fingerprint({ seed: "demo-purchase-v1", purchaseId: purchase.id }), resultRecordId: purchase.id },
      create: { id: "seed-demo-idempotency-purchase", key: purchaseKey, operation: "purchase.create", actorId: adminId, requestHash: fingerprint({ seed: "demo-purchase-v1", purchaseId: purchase.id }), resultRecordId: purchase.id },
    });

    const customerById = new Map<string, DemoCustomerSeed>();
    for (const customerSeed of DEMO_CUSTOMERS) {
      await tx.customer.upsert({
        where: { id: customerSeed.id },
        update: {
          name: customerSeed.name,
          phone: customerSeed.phone,
          normalizedPhone: customerSeed.phone,
          alternatePhone: null,
          normalizedAltPhone: null,
          note: "Demo customer profile; not a real contact.",
          status: "ACTIVE",
          homeStoreId: store.id,
          createdById: adminId,
          version: 1,
        },
        create: {
          id: customerSeed.id,
          name: customerSeed.name,
          phone: customerSeed.phone,
          normalizedPhone: customerSeed.phone,
          note: "Demo customer profile; not a real contact.",
          homeStoreId: store.id,
          createdById: adminId,
        },
      });
      await tx.customerAddress.upsert({
        where: { id: customerSeed.addressId },
        update: { customerId: customerSeed.id, label: "Demo address", addressLine: customerSeed.addressLine, district: customerSeed.district, area: customerSeed.area, additionalInfo: "Seed data only.", isDefault: true },
        create: { id: customerSeed.addressId, customerId: customerSeed.id, label: "Demo address", addressLine: customerSeed.addressLine, district: customerSeed.district, area: customerSeed.area, additionalInfo: "Seed data only.", isDefault: true },
      });
      customerById.set(customerSeed.id, customerSeed);
    }

    const employeeSeeds = [
      { id: "seed-demo-employee-sales", name: "Demo Sales Employee", phone: "01400000001", email: "sales@example.test", designation: "Sales Associate", joinDate: daysAgo(now, 300) },
      { id: "seed-demo-employee-inventory", name: "Demo Inventory Employee", phone: "01400000002", email: "inventory@example.test", designation: "Inventory Clerk", joinDate: daysAgo(now, 220) },
      { id: "seed-demo-employee-purchasing", name: "Demo Purchasing Employee", phone: "01400000003", email: "purchasing@example.test", designation: "Purchasing Coordinator", joinDate: daysAgo(now, 140) },
    ];
    for (const employee of employeeSeeds) {
      await tx.employee.upsert({
        where: { id: employee.id },
        update: { ...employee, address: "Demo employee address; sample data only.", status: "ACTIVE", userId: null },
        create: { ...employee, address: "Demo employee address; sample data only.", status: "ACTIVE", userId: null },
      });
    }

    const balances = new Map<string, SeededBalance>();
    const movementEvents: SeedMovement[] = [];
    for (const variant of seededVariants.values()) {
      const balance = { onHand: variant.stock, reserved: 0, version: 1 };
      balances.set(variant.id, balance);
      movementEvents.push({
        id: `seed-demo-movement-purchase-${variant.sku.toLowerCase()}`,
        storeId: store.id,
        variantId: variant.id,
        bucket: "ON_HAND",
        type: "PURCHASE_RECEIPT",
        quantity: variant.stock,
        resultingBalance: variant.stock,
        referenceType: "PURCHASE_RECEIPT",
        referenceId: receipt.id,
        reason: "Demo seed purchase receipt",
        note: "Seed data only; not a live transaction.",
        actorId: adminId,
        actorLabel: adminName,
        occurredAt: receivedAt,
      });
    }

    for (const orderSeed of [...DEMO_ORDERS].sort((left, right) => right.daysAgo - left.daysAgo)) {
      if (orderSeed.status === "PENDING") continue;
      const orderAt = daysAgo(now, orderSeed.daysAgo);
      for (const [lineIndex, line] of orderSeed.lines.entries()) {
        const variant = seededVariants.get(line.sku);
        if (!variant) throw new Error(`Missing seeded order variant ${line.sku}.`);
        const balance = balances.get(variant.id);
        if (!balance || balance.onHand < line.quantity) throw new Error(`Seeded order stock is insufficient for ${line.sku}.`);
        const movementPrefix = `seed-demo-movement-${orderSeed.slug}-${lineIndex + 1}`;
        const movementBase = {
          storeId: store.id,
          variantId: variant.id,
          referenceType: "ORDER" as const,
          referenceId: orderSeed.id,
          note: "Seed data only; not a live transaction.",
          actorId: adminId,
          actorLabel: adminName,
          occurredAt: orderAt,
        };

        if (orderSeed.status === "READY_TO_DISPATCH" || orderSeed.status === "DISPATCHED") {
          balance.reserved += line.quantity;
          balance.version += 1;
          movementEvents.push({
            ...movementBase,
            id: `${movementPrefix}-reserve`,
            bucket: "RESERVED",
            type: "RESERVATION",
            quantity: line.quantity,
            resultingBalance: balance.reserved,
            reason: "Demo order stock reserved",
          });
        }
        if (orderSeed.status === "DISPATCHED") {
          balance.onHand -= line.quantity;
          movementEvents.push({
            ...movementBase,
            id: `${movementPrefix}-dispatch`,
            bucket: "ON_HAND",
            type: "DISPATCH",
            quantity: -line.quantity,
            resultingBalance: balance.onHand,
            reason: "Demo parcel handed to courier",
          });
          balance.reserved -= line.quantity;
          balance.version += 1;
          movementEvents.push({
            ...movementBase,
            id: `${movementPrefix}-release`,
            bucket: "RESERVED",
            type: "RESERVATION_RELEASE",
            quantity: -line.quantity,
            resultingBalance: balance.reserved,
            reason: "Demo order reservation released on dispatch",
          });
        } else if (orderSeed.status === "DELIVERED") {
          balance.onHand -= line.quantity;
          balance.version += 1;
          movementEvents.push({
            ...movementBase,
            id: `${movementPrefix}-sale`,
            bucket: "ON_HAND",
            type: "DISPATCH",
            quantity: -line.quantity,
            resultingBalance: balance.onHand,
            reason: "Demo in-store sale",
          });
        }
      }
    }

    for (const orderSeed of DEMO_ORDERS) {
      const customer = customerById.get(orderSeed.customerId);
      if (!customer) throw new Error(`Missing seeded customer ${orderSeed.customerId}.`);
      const orderAt = daysAgo(now, orderSeed.daysAgo);
      const delivered = orderSeed.status === "DELIVERED";
      const lineStatus: DemoOrderSeed["status"] = orderSeed.status === "PENDING" ? "PENDING" : orderSeed.status;
      const lineData = orderSeed.lines.map((line, index) => {
        const variant = seededVariants.get(line.sku);
        if (!variant) throw new Error(`Missing seeded order variant ${line.sku}.`);
        const unitPrice = new Decimal(variant.sellingPrice);
        const lineTotal = unitPrice.mul(line.quantity);
        return {
          id: `seed-demo-order-line-${orderSeed.slug}-${index + 1}`,
          productId: variant.productId,
          variantId: variant.id,
          productTitle: variant.productTitle,
          variantLabel: variant.label,
          sku: variant.sku,
          imageUrl: null,
          listPriceSnapshot: unitPrice.toFixed(2),
          unitPrice: unitPrice.toFixed(2),
          quantity: line.quantity,
          lineDiscountType: null,
          lineDiscountValue: "0.00",
          lineDiscountAmount: "0.00",
          lineTotal: lineTotal.toFixed(2),
          orderDiscountAllocation: "0.00",
          productCostSnapshot: delivered || orderSeed.status === "DISPATCHED" ? variant.currentCost : null,
          status: lineStatus,
          inspectionStatus: "NOT_REQUIRED" as const,
          deliveredAt: delivered ? orderAt : null,
        };
      });
      const productTotal = lineData.reduce((sum, line) => sum.plus(line.lineTotal), new Decimal(0));
      const customerCollectable = productTotal.plus(orderSeed.deliveryCharge).toFixed(2);
      const inStore = orderSeed.channel === "IN_STORE";
      const orderData = {
        number: orderSeed.number,
        orderAt,
        channel: orderSeed.channel,
        status: orderSeed.status,
        courierStatus: "UNKNOWN" as const,
        settlementStatus: inStore ? "NOT_APPLICABLE" as const : "UNSETTLED" as const,
        storeId: store.id,
        customerId: customer.id,
        createdById: adminId,
        customerNameSnapshot: customer.name,
        phoneSnapshot: customer.phone,
        alternatePhoneSnapshot: null,
        addressSnapshot: customer.addressLine,
        districtSnapshot: customer.district,
        areaSnapshot: customer.area,
        internalNote: "Seeded demo order; not a live transaction.",
        courierNote: inStore ? null : "Demo order only; no real courier booking exists.",
        lineDiscountTotal: "0.00",
        grossProductAmount: productTotal.toFixed(2),
        orderDiscountType: null,
        orderDiscountValue: "0.00",
        orderDiscountAmount: "0.00",
        netProductAmount: productTotal.toFixed(2),
        deliveryCharge: orderSeed.deliveryCharge,
        customerCollectable,
        amountPaid: inStore ? customerCollectable : null,
        courierSyncRequired: false,
        lineResolutionNeeded: false,
        exchangedGoodsReceived: true,
        idempotencyKey: orderSeed.idempotencyKey,
      };
      const order = await tx.order.upsert({
        where: { idempotencyKey: orderSeed.idempotencyKey },
        update: orderData,
        create: { id: orderSeed.id, ...orderData },
        select: { id: true },
      });
      for (const line of lineData) {
        await tx.orderLine.upsert({
          where: { id: line.id },
          update: { ...line, orderId: order.id, version: 1 },
          create: { ...line, orderId: order.id },
        });
      }
      await tx.idempotencyKey.upsert({
        where: { key: orderSeed.idempotencyKey },
        update: { operation: "order.create", actorId: adminId, requestHash: fingerprint({ seed: "demo-order-v1", orderId: order.id, lines: lineData }), resultRecordId: order.id },
        create: { id: `seed-demo-idempotency-${orderSeed.slug}`, key: orderSeed.idempotencyKey, operation: "order.create", actorId: adminId, requestHash: fingerprint({ seed: "demo-order-v1", orderId: order.id, lines: lineData }), resultRecordId: order.id },
      });
      if (inStore) {
        await tx.storePaymentReceipt.upsert({
          where: { requestKey: "seed:demo:store-receipt:v1" },
          update: { orderId: order.id, amount: customerCollectable, method: "CASH", note: "Demo in-store receipt; not a live payment.", receivedAt: orderAt, recordedById: adminId },
          create: { id: "seed-demo-store-payment-receipt", orderId: order.id, amount: customerCollectable, method: "CASH", note: "Demo in-store receipt; not a live payment.", requestKey: "seed:demo:store-receipt:v1", receivedAt: orderAt, recordedById: adminId },
        });
      }
    }

    for (const movement of movementEvents) {
      await tx.inventoryMovement.upsert({ where: { id: movement.id }, update: movement, create: movement });
    }
    for (const variant of seededVariants.values()) {
      const balance = balances.get(variant.id);
      if (!balance) throw new Error(`Missing final stock balance for ${variant.sku}.`);
      await tx.storeInventory.upsert({
        where: { storeId_variantId: { storeId: store.id, variantId: variant.id } },
        update: { onHand: balance.onHand, reserved: balance.reserved, pendingInspection: 0, damaged: 0, version: balance.version },
        create: { storeId: store.id, variantId: variant.id, onHand: balance.onHand, reserved: balance.reserved, pendingInspection: 0, damaged: 0, version: balance.version },
      });
    }

    await tx.idempotencyKey.create({
      data: {
        id: "seed-demo-data-marker-v1",
        key: "seed:demo:data:v1",
        operation: "seed.demo.data",
        actorId: adminId,
        requestHash: fingerprint({ seed: "demo-data", version: 1 }),
        resultRecordId: store.id,
      },
    });
    return true;
  }, { maxWait: 10_000, timeout: 60_000 });
}

// Seed demo fixtures by default outside production; production requires explicit opt-in.
function shouldSeedDemoData(): boolean {
  if (process.env.BMS_SEED_DEMO_DATA === "true") return true;
  if (process.env.BMS_SEED_DEMO_DATA === "false") return false;
  return process.env.NODE_ENV !== "production";
}

async function main() {
  const databaseUrl = process.env.DATABASE_URL;
  const secret = process.env.BETTER_AUTH_SECRET;
  const adminName = process.env.ADMIN_NAME?.trim();
  const adminEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const adminPassword = process.env.ADMIN_PASSWORD;
  if (!databaseUrl) throw new Error("DATABASE_URL is required to seed the administrator.");
  if (!secret || secret.length < 32) throw new Error("Set a unique BETTER_AUTH_SECRET with at least 32 characters before seeding.");
  if (!adminName || !adminEmail || !adminPassword) throw new Error("Set ADMIN_NAME, ADMIN_EMAIL and ADMIN_PASSWORD in .env before seeding.");
  if (adminPassword.length < 12 || adminPassword.length > 128) throw new Error("ADMIN_PASSWORD must be between 12 and 128 characters.");

  const prisma = new PrismaClient({ adapter: new PrismaMariaDb(databaseOptions(databaseUrl)) });

  try {
    const admin = await prisma.$transaction(async (tx) => {
      const role = await tx.role.upsert({
        where: { name: "Administrator" },
        update: { description: "Full access to all business stores and modules.", isSystem: true, isAdministrator: true },
        create: { name: "Administrator", description: "Full access to all business stores and modules.", isSystem: true, isAdministrator: true },
        select: { id: true },
      });

      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      await tx.rolePermission.createMany({ data: PERMISSIONS.map((key) => ({ roleId: role.id, key })) });

      const user = await tx.user.upsert({
        where: { email: adminEmail },
        update: { name: adminName, isActive: true, roleId: role.id },
        create: { name: adminName, email: adminEmail, emailVerified: true, isActive: true, roleId: role.id },
        select: { id: true, name: true },
      });
      const credentialAccount = await tx.account.findUnique({
        where: { providerId_accountId: { providerId: "credential", accountId: user.id } },
        select: { id: true, password: true },
      });
      if (!credentialAccount) {
        await tx.account.create({
          data: { accountId: user.id, providerId: "credential", userId: user.id, password: await hashPassword(adminPassword) },
        });
      } else if (!credentialAccount.password) {
        await tx.account.update({ where: { id: credentialAccount.id }, data: { password: await hashPassword(adminPassword) } });
      }

      const businessName = process.env.BUSINESS_NAME?.trim();
      await tx.generalSettings.upsert({
        where: { id: 1 },
        update: businessName ? { businessName } : {},
        create: { id: 1, ...(businessName ? { businessName } : {}) },
      });
      return user;
    });

    console.info(`Administrator account is ready for ${adminEmail}. Existing credentials were left unchanged.`);
    if (shouldSeedDemoData()) {
      const seeded = await seedDemoData(prisma, admin.id, adminName);
      console.info(seeded
        ? `Seeded demo data for one store, ${DEMO_PRODUCTS.length} products, ${DEMO_PRODUCTS.reduce((sum, product) => sum + product.variants.length, 0)} variants, one purchase, ${DEMO_ORDERS.length} orders, ${DEMO_CUSTOMERS.length} customers and three employee profiles (no staff login accounts).`
        : "Demo data is already present; skipped it to avoid overwriting sample records or stock.");
    } else {
      console.info("Skipped demo data in production; set BMS_SEED_DEMO_DATA=true to seed the sample dataset explicitly.");
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("Database seed failed:", error);
  process.exitCode = 1;
});
