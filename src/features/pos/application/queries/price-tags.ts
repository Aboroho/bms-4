import 'server-only';

import type { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';

export type PriceTagVariantRow = {
  stockItemId: string;
  variantId: string | null;
  productTitle: string;
  variantLabel: string | null;
  sku: string;
  barcode: string | null;
  sellingPrice: string;
  discountPrice: string | null;
  effectivePrice: string;
  imageUrl: string | null;
  isActive: boolean;
  productStatus: string;
};

export type PriceTagSearchInput = { q?: string; page: number };

/** Paginated stock-item search for the price-tag printer. */
export async function searchPriceTagVariants(input: PriceTagSearchInput) {
    const q = (input.q ?? '').trim();
    const pageSize = 24;
    const where: Prisma.StockItemWhereInput = {
      // Inactive products appear ONLY on the Product List — never in stock views.
      product: { is: { status: 'ACTIVE' } },
      ...(q
        ? {
            OR: [
              { sku: { contains: q, mode: 'insensitive' } },
              { barcode: { contains: q, mode: 'insensitive' } },
              { title: { contains: q, mode: 'insensitive' } },
              { variantLabel: { contains: q, mode: 'insensitive' } },
              { product: { is: { title: { contains: q, mode: 'insensitive' } } } },
              { product: { is: { baseSku: { contains: q, mode: 'insensitive' } } } },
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
          barcode: true,
          variantId: true,
          variantLabel: true,
          title: true,
          sellingPrice: true,
          discountPrice: true,
          imageUrl: true,
          isActive: true,
          product: { select: { title: true, status: true, primaryImage: true } },
          variant: { select: { label: true, isActive: true, imageUrl: true } },
        },
      }),
      prisma.stockItem.count({ where }),
    ]);

    const mapped: PriceTagVariantRow[] = rows.map((row) => {
      const effective = row.discountPrice ?? row.sellingPrice;
      return {
        stockItemId: row.id,
        variantId: row.variantId ?? null,
        productTitle: row.product.title,
        variantLabel: row.variant?.label ?? row.variantLabel ?? null,
        sku: row.sku,
        barcode: row.barcode ?? null,
        sellingPrice: row.sellingPrice.toString(),
        discountPrice: row.discountPrice?.toString() ?? null,
        effectivePrice: effective.toString(),
        imageUrl: row.variant?.imageUrl ?? row.imageUrl ?? row.product.primaryImage ?? null,
        isActive: row.isActive && (row.variant ? row.variant.isActive : true),
        productStatus: row.product.status,
      };
    });

    return { rows: mapped, total, page: input.page, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
}
