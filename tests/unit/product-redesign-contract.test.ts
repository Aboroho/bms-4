import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';

/**
 * Source-level contracts for the product list and product detail redesign.
 *
 * These pin structural decisions that are easy to undo by accident and that
 * other suites cannot see: that the product list is a card grid with three
 * status tabs and no table, that Overview absorbed Content & media without
 * duplicating a description, that the remaining tabs stayed separate, and that
 * deletion is enforced on the server rather than only in the UI.
 */

const SRC = path.resolve(__dirname, '../../src');
const read = (relative: string) => readFileSync(path.join(SRC, relative), 'utf8');

describe('§1 product list is a card grid with three status tabs', () => {
  const page = read('app/(dashboard)/products/page.tsx');
  const list = read('features/catalogue/ui/components/product-grid-list.tsx');
  const card = read('features/catalogue/ui/components/product-card.tsx');

  it('uses a grid, not a table, and has no expandable rows', () => {
    expect(page).toContain('<ProductGrid');
    expect(page).not.toContain('DataTable');
    expect(page).not.toContain("from '@/components/shared/data-table-shell'");
    expect(card).not.toContain('<table');
    expect(card).not.toContain('ExpandToggle');
    expect(list).toContain('grid-cols-2');
    expect(list).not.toContain('grid-cols-1');
    expect(list).toContain('xl:grid-cols-5');
  });

  it('has exactly three separate status tabs with Active as the default', () => {
    expect(list).toContain("{ id: 'ACTIVE', label: 'Active' }");
    expect(list).toContain("{ id: 'INACTIVE', label: 'Inactive' }");
    expect(list).toContain("{ id: 'ARCHIVED', label: 'Archived' }");
    // Active is the default tab in the route.
    expect(page).toContain(": 'ACTIVE';");
    expect(page).toContain('PRODUCT_STATUS_TABS');
  });

  it('keeps search, filters, pagination and import/export working inside the tab', () => {
    expect(page).toContain('ResponsiveFilters');
    expect(page).toContain('<Pagination');
    expect(page).toContain('ProductTransferToolbar');
    expect(page).toContain('ProductSelectionProvider');
    // Every filter and the current tab survive a search.
    expect(page).toContain('<input type="hidden" name="status" value={filters.status} />');
    // Pagination carries the tab forward.
    expect(page).toContain('const makeHref = (nextPage: number) => hrefWith({ page: String(nextPage) });');
  });

  it('passes only serializable props across the server/client boundary', () => {
    // The tab strip and the grid are Client Components. The App Router cannot
    // serialize a function from a Server Component into one — doing so throws
    // at request time with a digest error and blanks the whole list, which no
    // type check, lint rule or jsdom test can catch. Hrefs must therefore
    // arrive as plain data.
    expect(page).toContain('hrefs={tabHrefs}');
    expect(page).not.toContain('makeHref={tabHref}');
    expect(list).toContain('hrefs: Record<ProductStatusTab, string>;');
    expect(list).not.toContain('makeHref:');
    // The server page builds them, and each one keeps the other filters.
    expect(page).toContain("ACTIVE: hrefWith({ status: 'ACTIVE', page: null })");
    // Pagination is a Server Component, so its function prop is fine.
    expect(read('components/shared/pagination.tsx')).not.toContain("'use client'");
    expect(page).toContain('<Pagination page={page} pageSize={PAGE_SIZE} total={total} makeHref={makeHref} />');
  });

  it('server-renders the list rather than bailing out to a client-only skeleton', () => {
    // Importing useSearchParams in a client module makes Next.js bail that
    // module out of server-side rendering, leaving the Product List as an
    // empty skeleton until hydration.
    expect(list).not.toContain('useSearchParams');
    expect(list).not.toContain("from 'next/navigation'");
  });

  it('shows image, title, base SKU, effective price and both actions on a card', () => {
    expect(card).toContain('product.primaryImage');
    expect(card).toContain('{product.title}');
    expect(card).toContain('{product.baseSku}');
    expect(card).toContain('formatMoney(product.price)');
    expect(card).toContain('View Product');
    expect(card).toContain('Add to Cart');
  });

  it('reuses the existing staff cart rather than a second implementation', () => {
    expect(card).toContain("import { useCart } from '@/features/cart/ui/cart-provider';");
    const dialog = read('features/catalogue/ui/components/add-to-cart-dialog.tsx');
    expect(dialog).toContain("import { useCart } from '@/features/cart/ui/cart-provider';");
    expect(dialog).toContain('cart.addItem');
    expect(dialog).toContain('snapshot: {');
    // No second cart store anywhere in the new components.
    expect(dialog).not.toContain('localStorage.setItem');
    expect(card).not.toContain('localStorage.setItem');
  });

  it('offers Add to Cart only for sellable products when the cart is enabled', () => {
    expect(card).toContain('const showAddToCart = product.sellable && cart.enabled;');
  });

  it('uses the shared responsive dialog, so the modal is a drawer on a phone', () => {
    const dialog = read('features/catalogue/ui/components/add-to-cart-dialog.tsx');
    expect(dialog).toContain("import { ResponsiveDialog } from '@/components/shared/responsive-dialog';");
    expect(dialog).toContain('mobileDefaultHeight');
  });
});

describe('§2 deletion is enforced on the server', () => {
  const command = read('features/catalogue/application/commands/delete-product.ts');
  const actions = read('features/catalogue/server/actions.ts');
  const action = read('features/catalogue/ui/components/product-delete-action.tsx');

  it('reuses the existing products.delete permission and adds no new key', () => {
    expect(command).toContain("can(user, 'products.delete')");
    expect(actions).toContain("permissions: ['products.delete']");
    const permissions = read('lib/permissions/catalogue.ts');
    expect(permissions).toContain("{ key: 'products.delete'");
  });

  it('checks the permission inside the command, not only in the UI', () => {
    expect(command).toContain("if (!user.isSuperAdmin && !can(user, 'products.delete')) {");
    expect(command).toContain("throw new ForbiddenError('You do not have permission to delete products.');");
  });

  it('locks the product row and re-checks associations inside the transaction', () => {
    expect(command).toContain('FOR UPDATE');
    expect(command).toContain('withTransaction');
    expect(command).toContain('const counts = await readProductDeletionCounts(tx, productId);');
    expect(command).toContain('if (!eligibility.eligible) {');
  });

  it('counts every protected association', () => {
    for (const model of [
      'client.orderLine.count',
      'client.purchaseLine.count',
      'client.purchaseReceiptLine.count',
      'client.transferLine.count',
      'client.inventoryMovement.count',
      'client.inventoryAdjustmentLine.count',
      'client.inventoryBalance.count',
      'client.rackStock.count',
      'client.rackPending.count',
      'client.ecommerceSiteProduct.count',
      'client.ecommerceProductReview.count',
      'client.ecommerceWishlistItem.count',
    ]) {
      expect(command, model).toContain(model);
    }
  });

  it('requires a typed confirmation verified on the server', () => {
    expect(actions).toContain('product.baseSku.trim().toLowerCase() !== input.confirmation.trim().toLowerCase()');
    expect(action).toContain('const confirmed = confirmation.trim().toLowerCase() === baseSku.trim().toLowerCase();');
    expect(action).toContain('disabled={!confirmed || pending}');
  });

  it('keeps archive a separate reversible operation', () => {
    const lifecycle = read('features/catalogue/application/commands/product-lifecycle.ts');
    expect(lifecycle).toContain('export async function archiveProduct');
    expect(lifecycle).toContain('export async function restoreProduct');
    // Archiving never deletes.
    expect(lifecycle).not.toContain('.delete(');
  });
});

describe('§3 product detail overview', () => {
  const page = read('app/(dashboard)/products/[id]/page.tsx');

  it('merges Overview and Content & media into a single Overview tab', () => {
    expect(page).toContain("{ id: 'overview', label: 'Overview', content: overview }");
    // No separate content tab remains — only the explanatory comment mentions it.
    expect(page).not.toContain("id: 'content'");
    expect(page).not.toContain("label: 'Content & media'");
    expect(page).not.toContain('const contentTab');
  });

  it('keeps the other tabs distinct', () => {
    expect(page).toContain("{ id: 'variants',");
    expect(page).toContain("{ id: 'inventory',");
    expect(page).toContain("{ id: 'ecommerce',");
    expect(page).toContain("{ id: 'activity',");
    expect(page).toContain("id: 'reviews'");
  });

  it('does not render the same description twice', () => {
    // Each description is rendered by exactly one <RichContent>: the short one
    // as the summary under the title, the long one in its own card. (The field
    // is named twice in each case — once in the presence check, once as the
    // prop — so the render count is what matters.)
    expect(page.match(/<RichContent html=\{product\.shortDescriptionHtml\}/g) ?? []).toHaveLength(1);
    expect(page.match(/<RichContent html=\{product\.descriptionHtml\}/g) ?? []).toHaveLength(1);
    // And neither is rendered a second time as plain text.
    expect(page.match(/\{product\.shortDescription\}/g) ?? []).toHaveLength(1);
    expect(page.match(/\{product\.description\}/g) ?? []).toHaveLength(1);
  });

  it('uses the existing rich-content sanitization rather than raw HTML', () => {
    expect(page).toContain("import { RichContent } from '@/features/catalogue/ui/components/rich-content';");
    expect(page).not.toContain('dangerouslySetInnerHTML');
    const rich = read('features/catalogue/ui/components/rich-content.tsx');
    expect(rich).toContain("import { sanitizeRichHtml } from '@/lib/rich-text/sanitize';");
    expect(rich).toContain('sanitizeRichHtml(html, { allowImages: true })');
  });

  it('renders the real size-guide chart, not just its title', () => {
    expect(page).toContain("import { SizeGuideChart } from '@/features/catalogue/ui/components/size-guide-chart';");
    expect(page).toContain('<SizeGuideChart guide={effectiveSizeGuide}');
    const chart = read('features/catalogue/ui/components/size-guide-chart.tsx');
    expect(chart).toContain('guide.chart.columns.map');
    expect(chart).toContain('guide.chart.rows.map');
    // The existing resolution rule is reused, not re-implemented.
    expect(page).toContain('resolveEffectiveSizeGuide({');
  });

  it('never mixes site-specific ecommerce data or reviews into the core product information', () => {
    // Reviews keep their own tab and their own permission.
    expect(page).toContain("const canViewReviews = user.isSuperAdmin || can(user, 'ecommerce.view');");
    // The Overview composition takes no review or site props.
    const overview = read('features/catalogue/ui/components/product-overview.tsx');
    expect(overview).not.toContain('review');
    expect(overview).not.toContain('site');
  });

  it('hands the Overview its base image for the shared selection preview', () => {
    // The purchase panel resolves the preview from `product.imageUrl` via the
    // shared selection rules; without this field it shows no preview at all.
    const overviewQuery = read('features/catalogue/application/queries/product-overview.ts');
    expect(overviewQuery).toContain('imageUrl: product.primaryImage,');
    const panel = read('features/catalogue/ui/components/product-purchase-panel.tsx');
    expect(panel).toContain('selectionPreviewImage(');
    expect(panel).toContain("from '../../domain/variant-selection';");
  });

  it('preserves the editing entry points and permissions', () => {
    expect(page).toContain("canAny(user, 'products.content.edit', 'products.pricing.edit', 'products.media.manage', 'products.stock_policy.manage')");
    expect(page).toContain('/edit');
  });

  it('keeps the quick-edit dialogs on the client side of the boundary', () => {
    /*
     * The page used to render ClassificationDialog / ProductPricingDialog /
     * StockPolicyDialog itself, passing each a `trigger` FUNCTION. A Server
     * Component cannot serialise a function to a Client Component, so every
     * product page render threw and those menu rows never appeared in the app.
     * The page now sends plain values and the dialogs are built inside the
     * client menu. This test exists so the bug cannot be reintroduced.
     */
    const menu = read('features/catalogue/ui/components/product-detail-actions.tsx');
    expect(menu).toContain('<ClassificationDialog');
    expect(menu).toContain('<ProductPricingDialog');
    expect(menu).toContain('<StockPolicyDialog');
    expect(page).not.toContain('<ClassificationDialog');
    expect(page).not.toContain('<ProductPricingDialog');
    expect(page).not.toContain('<StockPolicyDialog');
  });

  it('resolves variants through the existing pricing and image-inheritance rules', () => {
    const query = read('features/catalogue/application/queries/product-overview.ts');
    expect(query).toContain("from '../../domain/pricing'");
    expect(query).toContain('resolveEffectivePricing(');
    expect(query).toContain('resolveStockItemImage({');
    expect(query).toContain('attributeImageMap(product.attributes)');
  });

  it('does not generate variant combinations', () => {
    const picker = read('features/catalogue/ui/components/product-purchase-panel.tsx');
    // Values offered must come from a real variant, and an impossible value is
    // disabled rather than hidden.
    expect(picker).toContain('const offeredValues = React.useCallback(');
    expect(picker).toContain('variants.some((variant) => variant.attributeValueIds.includes(value.id))');
    expect(picker).toContain('const valueIsAvailable = React.useCallback(');
    expect(picker).toContain('return variants.some((variant) =>');
  });

  it('reuses useCart and cart snapshots on the product page', () => {
    const picker = read('features/catalogue/ui/components/product-purchase-panel.tsx');
    expect(picker).toContain("import { useCart } from '@/features/cart/ui/cart-provider';");
    expect(picker).toContain('cart.addItem({');
    expect(picker).not.toContain('localStorage.setItem');
  });
});

describe('§4 inventory uses one shared stock item component', () => {
  const detailPage = read('app/(dashboard)/products/[id]/page.tsx');
  const stockList = read('features/stock/ui/components/stock-product-list.tsx');
  const panel = read('features/catalogue/ui/components/product-inventory-panel.tsx');
  const visibility = read('features/stock/application/queries/stock-visibility.ts');

  it('renders StockItemRow on both the Stock page and Product Detail', () => {
    expect(stockList).toContain('<StockItemRow');
    expect(panel).toContain('<StockItemRow');
    expect(stockList).not.toContain('function VariantRow(');
  });

  it('reads stock through the Stock feature on Product Detail', () => {
    expect(detailPage).toContain("import { getProductInventoryView } from '@/features/stock/server';");
    expect(detailPage).toContain('getProductInventoryView(user, product.id)');
    expect(detailPage).not.toContain('StockBalanceFigure');
  });

  it('resolves the Inventory tab scope from inventory.view, not from the Stock scopes', () => {
    /*
     * The Inventory tab used to call `resolveStoreScopes`, which derives its set
     * from `orders.create` and `inventory.stock.view` — the Stock page's and the
     * order picker's question. The two permissions are separate and stay
     * separate; the Stock page's own scope rule below is untouched.
     */
    const inventoryRead = visibility.slice(visibility.indexOf('export async function getProductInventoryView'));
    expect(inventoryRead).toContain('await resolveInventoryViewStoreIds(user)');
    expect(inventoryRead.slice(0, inventoryRead.indexOf('export async function getProductInventoryStoreBreakdown'))).not.toContain(
      'resolveStoreScopes(user)',
    );
    // The bucket folding is still the shared helper, not a reimplementation.
    expect(inventoryRead).toContain('figures = buildFigureIndex(balances, scope);');
    expect(visibility).toContain("from '@/lib/auth/store-scopes';");
  });

  it('keeps the Stock page scope resolution and bucket folding unchanged', () => {
    // The Stock page's own read still resolves order + stock-visibility scopes.
    expect(visibility).toContain('const scopes = await resolveStoreScopes(user);');
    expect(visibility).toContain('figures = buildFigureIndex(storeBalances, scopes);');
    expect(visibility).toContain('bucket: { in: [...SCOPED_BUCKETS] }');
  });

  it('does not hide inactive or archived stock on the product read', () => {
    const productRead = visibility.slice(visibility.indexOf('export async function getProductStockVisibility'));
    // The Stock page filters to active items; the product read deliberately does not.
    expect(productRead).not.toContain('where: { isActive: true },');
    expect(visibility).toContain('// No `isActive` filter: historical stock stays visible whatever its status.');
  });

  it('keeps the ledger in the Activity tab', () => {
    expect(detailPage).toContain("{ id: 'activity', label: 'Activity', content: activityTab }");
    expect(detailPage).toContain('Stock ledger');
    expect(panel).not.toContain('movements.map');
  });

  it('preserves the ?variant= deep link', () => {
    expect(detailPage).toContain("const variantParam = (Array.isArray(query.variant) ? query.variant[0] : query.variant) ?? '';");
    expect(detailPage).toContain('focusedStockItemId={focusedStockItemId}');
    expect(panel).toContain('highlighted={focusedStockItemId === item.stockItemId}');
  });
});
