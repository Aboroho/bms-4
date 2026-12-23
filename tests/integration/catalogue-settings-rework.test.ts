import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createAttribute, createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import {
  addAttributeValueAndPropagate,
  createCategory as createCategoryCommand,
  deleteAttributeValue,
  renameAttributeValue,
  setCategoryParent,
} from '@/features/settings/server';
import type { CreateProductInput } from '@/features/catalogue/shared';

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
});

function baseInput(overrides: Partial<CreateProductInput> & { categoryId: string }): CreateProductInput {
  return {
    title: unique('Product'),
    baseSku: unique('SKU').toUpperCase(),
    productType: 'REGULAR',
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
    ...overrides,
  } as CreateProductInput;
}

/**
 * A variant product that varies by the attribute, with its variant built from
 * one specific value. Every *other* value of the attribute only has the
 * automatically propagated option link — exactly the distinction the deletion
 * rule draws.
 */
async function productWithVariantBuiltFrom(attribute: { id: string }, attributeValueId: string) {
  const category = await createCategory(prisma);
  return createProduct(
    admin,
    baseInput({
      categoryId: category.id,
      productType: 'VARIANT',
      attributeIds: [attribute.id],
      variants: [
        {
          sku: unique('VAR').toUpperCase(),
          label: null,
          attributeValueIds: { [attribute.id]: attributeValueId },
          sellingPrice: '1000.00',
          cost: '600.00',
          isActive: true,
        },
      ],
    }),
  );
}

describe('attribute value deletion rule', () => {
  it('deletes a value whose only references are propagated ProductAttributeValue option links, removing the links in the same transaction', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    // The product's variant is built from Blue…
    await productWithVariantBuiltFrom(colour, colour.values[1]!.id);
    // …then Green is added and propagated onto the product — exactly the
    // automatically created option links the rule must not treat as usage.
    await addAttributeValueAndPropagate(admin, { attributeId: colour.id, value: 'Green' });
    const green = await prisma.attributeValue.findFirstOrThrow({ where: { attributeId: colour.id, value: 'Green' } });
    const linksBefore = await prisma.productAttributeValue.count({ where: { attributeValueId: green.id } });
    expect(linksBefore).toBeGreaterThan(0);
    expect(await prisma.productVariantAttribute.count({ where: { attributeValueId: green.id } })).toBe(0);

    await deleteAttributeValue(admin, { id: green.id, confirmName: 'Green' });

    // The value and every propagated option link are gone together.
    expect(await prisma.attributeValue.findUnique({ where: { id: green.id } })).toBeNull();
    expect(await prisma.productAttributeValue.count({ where: { attributeValueId: green.id } })).toBe(0);
    // The attribute itself, its other values and the variant are untouched.
    expect(await prisma.attributeValue.count({ where: { attributeId: colour.id } })).toBe(2);
    expect(await prisma.productVariantAttribute.count({ where: { attributeValueId: colour.values[1]!.id } })).toBeGreaterThan(0);
    // Audited with the removed link count.
    const activity = await prisma.activityLog.findFirst({
      where: { action: 'ATTRIBUTE_VALUE_DELETED', entityId: green.id },
    });
    expect(activity).not.toBeNull();
  });

  it('refuses deletion while a product variant is built from the value, keeping value and links intact', async () => {
    const size = await createAttribute(prisma, 'Size', ['42']);
    const value = size.values[0]!;
    await productWithVariantBuiltFrom(size, value.id);

    await expect(deleteAttributeValue(admin, { id: value.id, confirmName: '42' })).rejects.toThrow(/variant/i);

    expect(await prisma.attributeValue.findUnique({ where: { id: value.id } })).not.toBeNull();
    expect(await prisma.productVariantAttribute.count({ where: { attributeValueId: value.id } })).toBeGreaterThan(0);
    expect(await prisma.productAttributeValue.count({ where: { attributeValueId: value.id } })).toBeGreaterThan(0);
  });

  it('re-checks variant references inside the transaction even when only option links existed a moment earlier', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    const red = colour.values[0]!;
    // First the variant is built from Blue, so Red has only its propagated
    // option link and would be deletable…
    await productWithVariantBuiltFrom(colour, colour.values[1]!.id);
    expect(await prisma.productVariantAttribute.count({ where: { attributeValueId: red.id } })).toBe(0);
    expect(await prisma.productAttributeValue.count({ where: { attributeValueId: red.id } })).toBeGreaterThan(0);
    // …then, "after the page rendered", a second product builds a variant
    // from Red. The delete must see the new reference, not the stale count.
    await productWithVariantBuiltFrom(colour, red.id);

    await expect(deleteAttributeValue(admin, { id: red.id, confirmName: 'Red' })).rejects.toThrow(/variant/i);
    expect(await prisma.attributeValue.findUnique({ where: { id: red.id } })).not.toBeNull();
  });

  it('keeps the typed-confirmation safeguard: a wrong confirmation deletes nothing', async () => {
    const colour = await createAttribute(prisma, 'Colour', ['Red', 'Blue']);
    await productWithVariantBuiltFrom(colour, colour.values[1]!.id);
    const red = colour.values[0]!;
    expect(await prisma.productAttributeValue.count({ where: { attributeValueId: red.id } })).toBeGreaterThan(0);
    await expect(deleteAttributeValue(admin, { id: red.id, confirmName: 'Wrong' })).rejects.toThrow(/does not match/i);
    expect(await prisma.attributeValue.findUnique({ where: { id: red.id } })).not.toBeNull();
    expect(await prisma.productAttributeValue.count({ where: { attributeValueId: red.id } })).toBeGreaterThan(0);
  });
});

describe('attribute value rename', () => {
  it('renames a value in place, regenerates its slug and audits the change', async () => {
    const size = await createAttribute(prisma, 'Size', ['42']);
    const value = size.values[0]!;
    const renamed = await renameAttributeValue(admin, { id: value.id, value: '43' });
    expect(renamed.value).toBe('43');
    const stored = await prisma.attributeValue.findUniqueOrThrow({ where: { id: value.id } });
    expect(stored.value).toBe('43');
    expect(stored.slug).toBe('43');
    const activity = await prisma.activityLog.findFirst({ where: { action: 'ATTRIBUTE_VALUE_RENAMED', entityId: value.id } });
    expect(activity).not.toBeNull();
  });

  it('refuses a rename that duplicates another value of the same attribute', async () => {
    const size = await createAttribute(prisma, 'Size', ['42', '44']);
    await expect(renameAttributeValue(admin, { id: size.values[0]!.id, value: '44' })).rejects.toThrow(/already exists/i);
    expect((await prisma.attributeValue.findUniqueOrThrow({ where: { id: size.values[0]!.id } })).value).toBe('42');
  });
});

describe('category parent cycle protection', () => {
  async function chain() {
    const root = await createCategoryCommand(admin, { name: unique('Root'), parentId: null, isActive: true });
    const child = await createCategoryCommand(admin, { name: unique('Child'), parentId: root.id, isActive: true });
    const grandchild = await createCategoryCommand(admin, { name: unique('Grandchild'), parentId: child.id, isActive: true });
    return { root, child, grandchild };
  }

  it('refuses to make a category its own parent', async () => {
    const { root } = await chain();
    await expect(setCategoryParent(admin, { id: root.id, parentId: root.id })).rejects.toThrow(/own parent|itself/i);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: root.id } })).parentId).toBeNull();
  });

  it('refuses to move a category beneath one of its own descendants', async () => {
    const { root, grandchild } = await chain();
    await expect(setCategoryParent(admin, { id: root.id, parentId: grandchild.id })).rejects.toThrow(/loop/i);
    expect((await prisma.category.findUniqueOrThrow({ where: { id: root.id } })).parentId).toBeNull();
  });

  it('allows a valid move: under another branch and back to the top level', async () => {
    const { root, child } = await chain();
    const other = await createCategoryCommand(admin, { name: unique('Other'), parentId: null, isActive: true });
    await setCategoryParent(admin, { id: child.id, parentId: other.id });
    expect((await prisma.category.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBe(other.id);
    await setCategoryParent(admin, { id: child.id, parentId: null });
    expect((await prisma.category.findUniqueOrThrow({ where: { id: child.id } })).parentId).toBeNull();
    expect((await prisma.category.findUniqueOrThrow({ where: { id: root.id } })).parentId).toBeNull();
  });
});
