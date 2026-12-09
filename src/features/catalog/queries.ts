import "server-only";

import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

export async function getProducts(actor: Actor, options: { query?: string; status?: string; page?: number; pageSize?: number }) {
  const page = Math.max(1, options.page ?? 1);
  const pageSize = Math.min(100, Math.max(10, options.pageSize ?? 25));
  const query = options.query?.trim();
  const where = {
    ...(options.status && options.status !== "ALL" ? { status: options.status as "ACTIVE" | "INACTIVE" | "ARCHIVED" } : {}),
    ...(query ? {
      OR: [
        { title: { contains: query } },
        { baseSku: { contains: query } },
        { variants: { some: { sku: { contains: query } } } },
      ],
    } : {}),
  };
  const showCosts = actor.isAdministrator || actor.permissions.has("costs.view");
  const [rows, count] = await Promise.all([
    prisma.product.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true, title: true, slug: true, baseSku: true, description: true, status: true, sellingPrice: true, discountPrice: true,
        currentCost: showCosts, primaryImageUrl: true, createdAt: true,
        category: { select: { id: true, name: true } },
        brand: { select: { id: true, name: true } },
        variants: {
          orderBy: { sku: "asc" },
          select: {
            id: true, sku: true, label: true, status: true, sellingPrice: true, discountPrice: true,
            currentCost: showCosts, costMode: true,
            options: { select: { attributeValue: { select: { value: true, attribute: { select: { name: true } } } } } },
          },
        },
      },
    }),
    prisma.product.count({ where }),
  ]);

  return {
    page,
    pageSize,
    count,
    pageCount: Math.max(1, Math.ceil(count / pageSize)),
    rows: rows.map((product) => ({
      ...product,
      sellingPrice: product.sellingPrice.toString(),
      discountPrice: product.discountPrice?.toString() ?? null,
      currentCost: product.currentCost?.toString() ?? null,
      variants: product.variants.map((variant) => ({
        ...variant,
        sellingPrice: variant.sellingPrice?.toString() ?? null,
        discountPrice: variant.discountPrice?.toString() ?? null,
        currentCost: variant.currentCost?.toString() ?? null,
        attributes: variant.options.map(({ attributeValue }) => `${attributeValue.attribute.name}: ${attributeValue.value}`),
      })),
    })),
  };
}

export async function getProductFormOptions() {
  const [categories, brands] = await Promise.all([
    prisma.category.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
    prisma.brand.findMany({ where: { status: "ACTIVE" }, select: { id: true, name: true }, orderBy: { name: "asc" } }),
  ]);
  return { categories, brands };
}
