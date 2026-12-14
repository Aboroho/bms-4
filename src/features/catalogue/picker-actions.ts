'use server';

import { requirePermission } from '@/lib/auth/session';
import { ok, toActionResult, type ActionResult } from '@/lib/errors';
import { searchVariants } from '@/features/catalogue/queries';

/**
 * Variant search used by every line picker.
 *
 * The caller must be able to see the catalog *and* to build at least one
 * document, so a view-only user cannot use the picker as a data export. The
 * store selector only narrows availability; it never widens access, because the
 * caller still passes the store they are working in.
 */
export type PickerVariant = {
  id: string;
  productId: string;
  sku: string;
  barcode: string | null;
  productTitle: string;
  variantLabel: string;
  imageUrl: string | null;
  price: string;
  available: number;
};

export async function searchVariantsAction(input: unknown): Promise<ActionResult<PickerVariant[]>> {
  try {
    await requirePermission('products.view');
    const payload = input as { query?: unknown; storeId?: unknown };
    const query = typeof payload?.query === 'string' ? payload.query.slice(0, 80) : '';
    const storeId = typeof payload?.storeId === 'string' && payload.storeId ? payload.storeId : null;
    const variants = await searchVariants(query, storeId, 25);
    return ok(
      variants.map((variant) => ({
        id: variant.id,
        productId: variant.productId,
        sku: variant.sku,
        barcode: variant.barcode,
        productTitle: variant.productTitle,
        variantLabel: variant.variantLabel,
        imageUrl: variant.imageUrl,
        price: variant.sellingPrice,
        available: variant.available,
      })),
    );
  } catch (error) {
    return toActionResult(error);
  }
}
