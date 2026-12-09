import "server-only";

import { prisma } from "@/lib/db";

export async function getCatalogSettings() {
  const [categories, brands, attributes] = await Promise.all([
    prisma.category.findMany({
      orderBy: { name: "asc" },
      select: { id: true, name: true, slug: true, description: true, status: true, parentId: true, _count: { select: { products: true, children: true } } },
    }),
    prisma.brand.findMany({
      orderBy: [{ status: "asc" }, { name: "asc" }],
      select: { id: true, name: true, status: true, _count: { select: { products: true } } },
    }),
    prisma.attribute.findMany({
      orderBy: { name: "asc" },
      select: {
        id: true, name: true, code: true, status: true,
        _count: { select: { products: true } },
        values: {
          orderBy: [{ sortOrder: "asc" }, { value: "asc" }],
          select: { id: true, value: true, code: true, sortOrder: true, status: true, _count: { select: { variants: true } } },
        },
      },
    }),
  ]);
  const byId = new Map(categories.map((category) => [category.id, category]));
  const pathFor = (id: string) => {
    const path: string[] = [];
    const seen = new Set<string>();
    let category = byId.get(id);
    while (category && !seen.has(category.id)) {
      seen.add(category.id);
      path.unshift(category.name);
      category = category.parentId ? byId.get(category.parentId) : undefined;
    }
    return path;
  };
  return {
    categories: categories.map((category) => ({ ...category, path: pathFor(category.id) })).sort((a, b) => a.path.join(" / ").localeCompare(b.path.join(" / "))),
    brands,
    attributes,
  };
}
