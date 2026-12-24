import 'server-only';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { sizeGuideChartSchema, type SizeGuideChart } from '@/features/catalogue/domain/size-guide';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Read models for the product editor's category-scoped extras: the category's
 * reusable attribute definitions and its size guide. Authorization happens at
 * the action/route boundary (`products.view` to read, `catalog.attributes.manage`
 * / `catalog.categories.manage` to change definitions and guides); these
 * functions only project data.
 */

export type CategoryAttributeField = {
  id: string;
  name: string;
  inputType: 'TEXT' | 'SELECT';
  isFilterable: boolean;
  options: Array<{ id: string; value: string }>;
};

/** Active attribute definitions of one category, in display order. */
export async function listCategoryAttributeFields(user: SessionUser, categoryId: string): Promise<CategoryAttributeField[]> {
  void user;
  const category = await prisma.category.findUnique({ where: { id: categoryId }, select: { id: true } });
  if (!category) throw new NotFoundError('Category');
  const rows = await prisma.categoryAttribute.findMany({
    where: { categoryId, isActive: true },
    orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      name: true,
      inputType: true,
      isFilterable: true,
      options: { select: { id: true, value: true }, orderBy: { position: 'asc' } },
    },
  });
  return rows;
}

export type CategorySizeGuideView = {
  title: string | null;
  notes: string | null;
  chart: SizeGuideChart;
  updatedByName: string | null;
  updatedAt: Date;
} | null;

/** The category's size guide (for the product form's inherited display). */
export async function getCategorySizeGuide(user: SessionUser, categoryId: string): Promise<CategorySizeGuideView> {
  void user;
  const guide = await prisma.categorySizeGuide.findUnique({
    where: { categoryId },
    select: { title: true, notes: true, chart: true, updatedByName: true, updatedAt: true },
  });
  if (!guide) return null;
  const parsed = sizeGuideChartSchema.safeParse(guide.chart);
  if (!parsed.success) return null;
  return { title: guide.title, notes: guide.notes, chart: parsed.data, updatedByName: guide.updatedByName, updatedAt: guide.updatedAt };
}
