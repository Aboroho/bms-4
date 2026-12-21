import 'server-only';
import { prisma } from '@/lib/db';

/**
 * The taxonomy the catalogue is built from.
 *
 * Every list carries the usage counts the settings screen shows and the safe
 * delete path needs: products for categories and brands, products and variants
 * for an attribute and each of its values. Counts are for the UI only — the
 * delete commands re-read them inside the transaction before removing anything.
 */
export async function listCatalogueSettings() {
  const [categories, brands, attributes] = await Promise.all([
    prisma.category.findMany({
      orderBy: [{ name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        isActive: true,
        parentId: true,
        _count: { select: { products: true, children: true } },
      },
    }),
    prisma.brand.findMany({
      orderBy: { name: 'asc' },
      select: { id: true, name: true, slug: true, isActive: true, _count: { select: { products: true } } },
    }),
    prisma.attribute.findMany({
      orderBy: [{ position: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        slug: true,
        isActive: true,
        supportsImages: true,
        position: true,
        _count: { select: { productAttributes: true } },
        values: {
          orderBy: { position: 'asc' },
          select: {
            id: true,
            value: true,
            isActive: true,
            _count: { select: { variants: true, productAttributeValues: true } },
          },
        },
      },
    }),
  ]);
  return { categories, brands, attributes };
}

export type CatalogueSettings = Awaited<ReturnType<typeof listCatalogueSettings>>;
