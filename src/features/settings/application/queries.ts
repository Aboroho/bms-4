import 'server-only';
import { prisma } from '@/lib/db';

export async function listCatalogueSettings() {
  const [categories, brands, attributes] = await Promise.all([
    prisma.category.findMany({
      orderBy: [{ name: 'asc' }],
      select: { id: true, name: true, slug: true, isActive: true, parentId: true, _count: { select: { products: true, children: true } } },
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
        values: { orderBy: { position: 'asc' }, select: { id: true, value: true, isActive: true } },
      },
    }),
  ]);
  return { categories, brands, attributes };
}
