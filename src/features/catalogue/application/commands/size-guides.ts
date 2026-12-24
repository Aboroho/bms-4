import 'server-only';
import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { NotFoundError } from '@/lib/errors';
import { recordActivity } from '@/lib/activity';
import { sizeGuideChartSchema, type SizeGuideChart } from '@/features/catalogue/domain/size-guide';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Reusable category-level size charts. A guide is informational only — the
 * purchasable sizes of a product stay variant attributes. Products may carry
 * their own override (Product.sizeGuideOverride, written by the product
 * commands); the effective guide resolves override → category → none in
 * domain/size-guide.ts.
 */

export type UpsertCategorySizeGuideInput = {
  categoryId: string;
  title?: string | null;
  notes?: string | null;
  chart: SizeGuideChart;
};

export async function upsertCategorySizeGuide(user: SessionUser, input: UpsertCategorySizeGuideInput): Promise<{ id: string }> {
  const chart = sizeGuideChartSchema.parse(input.chart);
  return withTransaction(async (tx) => {
    const category = await tx.category.findUnique({ where: { id: input.categoryId }, select: { id: true, name: true } });
    if (!category) throw new NotFoundError('Category');
    const title = input.title?.trim() || null;
    const notes = input.notes?.trim() || null;
    const saved = await tx.categorySizeGuide.upsert({
      where: { categoryId: category.id },
      create: { categoryId: category.id, title, notes, chart, updatedByName: user.name },
      update: { title, notes, chart, updatedByName: user.name },
      select: { id: true },
    });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'CATEGORY_SIZE_GUIDE_SAVED',
      entityType: 'Category',
      entityId: category.id,
      entityRef: `${category.name} · size guide`,
      afterData: { title, columns: chart.columns.length, rows: chart.rows.length },
    });
    return saved;
  });
}

export async function deleteCategorySizeGuide(user: SessionUser, input: { categoryId: string }): Promise<{ categoryId: string }> {
  return withTransaction(async (tx) => {
    const existing = await tx.categorySizeGuide.findUnique({
      where: { categoryId: input.categoryId },
      select: { id: true, category: { select: { name: true } } },
    });
    if (!existing) throw new NotFoundError('Size guide');
    await tx.categorySizeGuide.delete({ where: { id: existing.id } });
    await recordActivity(tx, user, {
      module: 'products',
      action: 'CATEGORY_SIZE_GUIDE_DELETED',
      entityType: 'Category',
      entityId: input.categoryId,
      entityRef: `${existing.category.name} · size guide`,
    });
    return { categoryId: input.categoryId };
  });
}
