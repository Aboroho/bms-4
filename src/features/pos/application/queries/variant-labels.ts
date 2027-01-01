import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

/**
 * Variant search for the variant-label printer: sellable variants of ACTIVE
 * products, searchable by product name, base SKU, variant SKU (a lookup aid
 * only — it is never printed) and attribute values. Rows carry each variant's
 * ACTUAL attribute values with their stable `Attribute` ids so the page can
 * compose the two label rows from real data.
 */

export type VariantLabelVariantRow = {
  stockItemId: string;
  productTitle: string;
  baseSku: string;
  variantSku: string;
  attributeValues: { attributeId: string; attributeName: string; value: string }[];
};

export type VariantLabelSearchInput = { q?: string; page: number };

export async function searchVariantLabelVariants(input: VariantLabelSearchInput) {
  const q = (input.q ?? '').trim();
  const pageSize = 24;
  const where: Prisma.StockItemWhereInput = {
    // Inactive products appear ONLY on the Product List — never in stock views.
    product: { is: { status: 'ACTIVE' } },
    // Variant labels print attribute values, so only real variants apply.
    variantId: { not: null },
    ...(q
      ? {
          OR: [
            { sku: { contains: q, mode: 'insensitive' } },
            { product: { is: { title: { contains: q, mode: 'insensitive' } } } },
            { product: { is: { baseSku: { contains: q, mode: 'insensitive' } } } },
            { variant: { is: { attributes: { some: { attributeValue: { value: { contains: q, mode: 'insensitive' } } } } } } },
          ],
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.stockItem.findMany({
      where,
      orderBy: [{ product: { title: 'asc' } }, { sku: 'asc' }],
      skip: (input.page - 1) * pageSize,
      take: pageSize,
      select: {
        id: true,
        sku: true,
        product: { select: { title: true, baseSku: true } },
        variant: {
          select: {
            attributes: {
              orderBy: { id: 'asc' },
              select: {
                attributeId: true,
                attributeValue: { select: { value: true, attribute: { select: { id: true, name: true } } } },
              },
            },
          },
        },
      },
    }),
    prisma.stockItem.count({ where }),
  ]);

  const mapped: VariantLabelVariantRow[] = rows.map((row) => ({
    stockItemId: row.id,
    productTitle: row.product.title,
    baseSku: row.product.baseSku,
    variantSku: row.sku,
    attributeValues: row.variant?.attributes
      .filter((entry) => entry.attributeValue.attribute.id === entry.attributeId)
      .map((entry) => ({
        attributeId: entry.attributeId,
        attributeName: entry.attributeValue.attribute.name,
        value: entry.attributeValue.value,
      })) ?? [],
  }));

  return { rows: mapped, total, page: input.page, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}

/** Active attribute definitions for the row configuration selects. */
export async function listVariantLabelAttributeOptions(): Promise<{ id: string; name: string }[]> {
  return prisma.attribute.findMany({
    where: { isActive: true },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
    select: { id: true, name: true },
  });
}
