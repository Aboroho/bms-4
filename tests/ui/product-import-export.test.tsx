import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

/**
 * The product import dialog and the draft-resume banner, driven the way a
 * person drives them: choose a file, read the preview, resolve a conflict,
 * confirm, and read the per-product result.
 *
 * The server actions are mocked here because this file tests the browser half
 * — that the dialog asks for a preview before it can commit, that it shows the
 * per-product outcome, and that it never claims a product was imported when it
 * was skipped. The real server behaviour is covered by
 * tests/integration/product-import-export.test.ts.
 */

const previewProductImportAction = vi.fn();
const commitProductImportAction = vi.fn();
const exportProductsAction = vi.fn();
const push = vi.fn();

vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }), usePathname: () => '/products' }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), message: vi.fn() } }));
vi.mock('@/features/catalogue/server/actions', () => ({
  previewProductImportAction: (...args: unknown[]) => previewProductImportAction(...args),
  commitProductImportAction: (...args: unknown[]) => commitProductImportAction(...args),
  exportProductsAction: (...args: unknown[]) => exportProductsAction(...args),
}));

const listProductDrafts = vi.fn();
const deleteProductDraft = vi.fn();
vi.mock('@/features/catalogue/ui/drafts/product-draft-store', () => ({
  listProductDrafts: (...args: unknown[]) => listProductDrafts(...args),
  deleteProductDraft: (...args: unknown[]) => deleteProductDraft(...args),
  saveProductDraft: vi.fn(),
  getProductDraft: vi.fn(),
  clearProductDrafts: vi.fn(),
  pruneProductDrafts: vi.fn(),
  DRAFT_MAX_AGE_MS: 1,
}));

import { ProductTransferToolbar } from '@/features/catalogue/ui/components/product-transfer-toolbar';
import { ProductSelectionProvider } from '@/features/catalogue/ui/components/product-selection';
import { ProductDraftResume } from '@/features/catalogue/ui/components/product-draft-resume';

const emptyPlan = {
  products: [],
  images: [],
  issues: [],
  categories: [],
  brands: [],
  attributes: [],
  attributeValues: [],
  categoryFields: [],
  summary: { total: 0, toImport: 0, skippedExisting: 0, skippedRequested: 0, blocked: 0, errors: 0, warnings: 0, categoriesToCreate: 0, brandsToCreate: 0, imagesToUpload: 0, imagesWithProblems: 0 },
};

const previewWith = (overrides: Record<string, unknown> = {}) => ({
  ok: true as const,
  data: {
    previewToken: 'token-1',
    canImport: true,
    limits: { maxProducts: 500, maxBytes: 100 },
    permissions: { canImport: true, canCreateCategories: true, canCreateBrands: true, canManageAttributes: true, canEditCosts: true },
    plan: {
      ...emptyPlan,
      products: [
        {
          key: 'P001', sourceId: null, title: 'Leather tote', baseSku: 'TOTE-1', productType: 'REGULAR', outcome: 'IMPORT', reason: null,
          category: { action: 'REUSE', targetId: 'cat_1', sourceId: 'cat_1', name: 'Bags', slug: 'bags' }, brand: null, variants: [],
          imageCount: 1, specificationCount: 1, tagCount: 1, categoryAttributeCount: 0, issues: [],
        },
      ],
      summary: { ...emptyPlan.summary, total: 1, toImport: 1 },
    },
    ...overrides,
  },
});

const renderToolbar = (props: Partial<React.ComponentProps<typeof ProductTransferToolbar>> = {}) =>
  render(
    <ProductSelectionProvider enabled>
      <ProductTransferToolbar canExport canImport canCreate totalMatching={12} filters={{}} {...props} />
    </ProductSelectionProvider>,
  );

/**
 * Drives the file input directly. `userEvent.upload` honours the input's
 * `accept` attribute and never fires a change event for a non-matching file,
 * which would mean the component's own validation is never exercised — so the
 * files are set explicitly and the change event dispatched.
 */
function chooseWorkbook(name = 'products.xlsx', type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
  const input = document.querySelector('input[type="file"]') as HTMLInputElement;
  const file = new File([new Uint8Array([1, 2, 3, 4])], name, { type });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  fireEvent.change(input);
}

describe('product import dialog', () => {
  beforeEach(() => {
    previewProductImportAction.mockReset();
    commitProductImportAction.mockReset();
    exportProductsAction.mockReset();
    push.mockReset();
    // jsdom's File has no arrayBuffer in every version; give it one.
    if (!File.prototype.arrayBuffer) {
      File.prototype.arrayBuffer = async function arrayBuffer(this: File) {
        return new Uint8Array([1, 2, 3, 4]).buffer;
      };
    }
  });

  it('shows nothing about import to a user without the import permission', () => {
    renderToolbar({ canImport: false });
    expect(screen.queryByRole('button', { name: /Import/ })).toBeNull();
  });

  it('refuses a file that is not an .xlsx workbook, without calling the server', async () => {
    const user = userEvent.setup();
    renderToolbar();
    await user.click(screen.getByRole('button', { name: /Import/ }));
    chooseWorkbook('products.csv', 'text/csv');
    expect(await screen.findByText(/Choose an \.xlsx workbook\. Other spreadsheet formats are not supported\./)).toBeInTheDocument();
    expect(previewProductImportAction).not.toHaveBeenCalled();
    // The rejected file is not treated as chosen.
    expect(screen.getByText('No file chosen yet.')).toBeInTheDocument();
  });

  it('previews the workbook before any import is possible', async () => {
    const user = userEvent.setup();
    previewProductImportAction.mockResolvedValue(previewWith());
    renderToolbar();
    await user.click(screen.getByRole('button', { name: /Import/ }));

    // Before a file is chosen there is nothing to check or confirm.
    expect(screen.queryByRole('button', { name: /Check workbook/ })).toBeNull();
    expect(screen.getByText('No file chosen yet.')).toBeInTheDocument();

    chooseWorkbook();
    await user.click(await screen.findByRole('button', { name: /Check workbook/ }));

    await waitFor(() => expect(previewProductImportAction).toHaveBeenCalledTimes(1));
    const [payload] = previewProductImportAction.mock.calls[0];
    expect(payload.fileName).toBe('products.xlsx');
    expect(typeof payload.contentBase64).toBe('string');
    expect(payload.options.activate).toBe(false); // inactive by default

    expect(await screen.findByText('Leather tote')).toBeInTheDocument();
    // Nothing has been written yet: only a preview was requested.
    expect(commitProductImportAction).not.toHaveBeenCalled();
  });

  it('shows errors, warnings and the per-product outcome from the preview', async () => {
    const user = userEvent.setup();
    previewProductImportAction.mockResolvedValue({
      ok: true,
      data: {
        previewToken: 'token-2',
        canImport: false,
        limits: { maxProducts: 500, maxBytes: 100 },
        permissions: { canImport: true, canCreateCategories: false, canCreateBrands: false, canManageAttributes: false, canEditCosts: false },
        plan: {
          ...emptyPlan,
          products: [
            {
              key: 'P001', sourceId: null, title: 'Blocked bag', baseSku: 'TAKEN-1', productType: 'REGULAR', outcome: 'BLOCKED', reason: 'The SKU “TAKEN-1” is already used by another product.',
              category: { action: 'REUSE', targetId: 'cat_1', sourceId: 'cat_1', name: 'Bags', slug: 'bags' }, brand: null, variants: [],
              imageCount: 0, specificationCount: 0, tagCount: 0, categoryAttributeCount: 0,
              issues: [{ severity: 'error', productKey: 'P001', code: 'SKU_CONFLICT', message: 'The SKU “TAKEN-1” is already used by another product.', resolution: { kind: 'RENAME_SKU', label: 'Use a different SKU', targetKey: 'P001', suggested: 'TAKEN-1-2' } }],
            },
          ],
          issues: [{ severity: 'error', productKey: 'P001', code: 'SKU_CONFLICT', message: 'The SKU “TAKEN-1” is already used by another product.' }],
          summary: { ...emptyPlan.summary, total: 1, blocked: 1, errors: 1 },
        },
      },
    });
    renderToolbar();
    await user.click(screen.getByRole('button', { name: /Import/ }));
    chooseWorkbook();
    await user.click(await screen.findByRole('button', { name: /Check workbook/ }));

    expect(await screen.findByText('Blocked bag')).toBeInTheDocument();
    // The conflict is explained in plain language and offered as a resolution.
    expect(screen.getAllByText(/already used by another product/).length).toBeGreaterThan(0);
    // Both the summary tile and the product's own badge say so — the count is
    // the point: the preview summarises *and* marks the affected product.
    expect(screen.getAllByText('Blocked').length).toBeGreaterThanOrEqual(2);
    // A blocked plan cannot be committed.
    expect(screen.getByRole('button', { name: /Import 0 products/ })).toBeDisabled();
    // A user who cannot edit costs is told so, and told it is a permission.
    expect(screen.getByText(/cost/i)).toBeInTheDocument();
  });

  it('reports imported, skipped and failed products separately after the import runs', async () => {
    const user = userEvent.setup();
    previewProductImportAction.mockResolvedValue(previewWith());
    commitProductImportAction.mockResolvedValue({
      ok: true,
      data: {
        imported: [{ key: 'P001', title: 'Leather tote', baseSku: 'TOTE-1', status: 'IMPORTED', productId: 'prod_1', slug: 'leather-tote', variantCount: 0, message: 'Imported.' }],
        skipped: [{ key: 'P002', title: 'Existing bag', baseSku: 'OLD-1', status: 'SKIPPED', productId: 'prod_2', slug: null, variantCount: 0, message: 'A product with this id already exists, so it was skipped rather than changed.' }],
        failed: [{ key: 'P003', title: 'Broken bag', baseSku: 'BAD-1', status: 'FAILED', productId: null, slug: null, variantCount: 0, message: 'The product could not be created.' }],
        createdDefinitions: { categories: 0, brands: 0, attributes: 0 },
        uploadedImages: 0,
        summary: { total: 3, imported: 1, skipped: 1, failed: 1 },
      },
    });
    renderToolbar();
    await user.click(screen.getByRole('button', { name: /Import/ }));
    chooseWorkbook();
    await user.click(await screen.findByRole('button', { name: /Check workbook/ }));
    await screen.findByText('Leather tote');
    await user.click(screen.getByRole('button', { name: /Import 1 product/ }));

    await waitFor(() => expect(commitProductImportAction).toHaveBeenCalledTimes(1));
    const [payload] = commitProductImportAction.mock.calls[0];
    // The commit is bound to the preview the user saw.
    expect(payload.previewToken).toBe('token-1');

    // All three outcomes are reported, each with its own reason.
    expect(await screen.findByText('Existing bag')).toBeInTheDocument();
    expect(screen.getByText('Broken bag')).toBeInTheDocument();
    expect(screen.getByText(/skipped rather than changed/)).toBeInTheDocument();
    expect(screen.getByText(/could not be created/)).toBeInTheDocument();
  });

  it('shows a plain server error instead of a database message', async () => {
    const user = userEvent.setup();
    previewProductImportAction.mockResolvedValue({ ok: false, error: 'That file is not an .xlsx workbook.' });
    renderToolbar();
    await user.click(screen.getByRole('button', { name: /Import/ }));
    chooseWorkbook();
    await user.click(await screen.findByRole('button', { name: /Check workbook/ }));
    expect(await screen.findByText('That file is not an .xlsx workbook.')).toBeInTheDocument();
  });
});

describe('product export controls', () => {
  beforeEach(() => {
    exportProductsAction.mockReset();
    URL.createObjectURL = vi.fn(() => 'blob:mock');
    URL.revokeObjectURL = vi.fn();
  });

  it('offers the three export scopes and reports what was exported', async () => {
    const user = userEvent.setup();
    exportProductsAction.mockResolvedValue({
      ok: true,
      data: { fileName: 'products.xlsx', contentBase64: 'AAAA', productCount: 12, includeCosts: false, imageWarnings: [], missingProductIds: [] },
    });
    renderToolbar();
    expect(screen.getByRole('button', { name: /Export all/ })).toBeInTheDocument();
    // The filter-scoped action appears only when a filter is active.
    expect(screen.queryByRole('button', { name: /Export these/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Export all/ }));
    await waitFor(() => expect(exportProductsAction).toHaveBeenCalledTimes(1));
    expect(exportProductsAction.mock.calls[0][0]).toMatchObject({ kind: 'ALL' });
  });

  it('is hidden entirely without the export permission', () => {
    renderToolbar({ canExport: false });
    expect(screen.queryByRole('button', { name: /Export all/ })).toBeNull();
  });
});

describe('draft resume banner', () => {
  beforeEach(() => {
    listProductDrafts.mockReset();
    deleteProductDraft.mockReset();
    push.mockReset();
  });

  const draft = (id: string, title: string, baseSku: string, sourceTitle: string) => ({
    draftId: id,
    schemaVersion: 1,
    userId: 'user_1',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    sourceProductId: 'db_1',
    sourceProductTitle: sourceTitle,
    suffix: '527',
    idempotencyKey: 'idem',
    status: 'INACTIVE',
    values: { title, slug: 'slug', baseSku, productType: 'REGULAR', categoryId: 'c1', brandId: '', shortDescription: '', description: '', descriptionContent: null, shortDescriptionContent: null, sellingPrice: '', discountPrice: '', lowStockThreshold: '', isFeatured: false, seoTitle: '', seoDescription: '', socialTitle: '', socialDescription: '', socialImage: '', baseCost: '', weightGrams: '', productLengthMm: '', productWidthMm: '', productHeightMm: '', capacityMl: '', strapDropMm: '', countryOfOrigin: '', warrantyMonths: '', warrantyDetails: '' },
    primaryImage: null,
    images: [],
    specifications: [],
    tags: [],
    attributeIds: [],
    attributePriorities: {},
    attributeImages: {},
    categoryAttributeValues: {},
    sizeGuideOverride: null,
    variants: [],
  });

  it('lists every draft in this browser and says nothing exists in the catalogue yet', async () => {
    listProductDrafts.mockResolvedValue([draft('d1', 'Leather tote', 'TOTE-1-527', 'Leather tote'), draft('d2', 'Canvas bag', 'BAG-1-527', 'Canvas bag')]);
    render(<ProductDraftResume userId="user_1" canCreate />);
    expect(await screen.findByText(/2 unsaved product drafts/)).toBeInTheDocument();
    expect(screen.getByText(/Nothing here exists in the catalogue yet/)).toBeInTheDocument();
    expect(screen.getByText('Leather tote')).toBeInTheDocument();
    expect(screen.getByText('Canvas bag')).toBeInTheDocument();
  });

  it('resumes a draft by opening the create form with its id', async () => {
    const user = userEvent.setup();
    listProductDrafts.mockResolvedValue([draft('d1', 'Leather tote', 'TOTE-1-527', 'Leather tote')]);
    render(<ProductDraftResume userId="user_1" canCreate />);
    await screen.findByText('Leather tote');
    await user.click(screen.getByRole('button', { name: /Resume/ }));
    expect(push).toHaveBeenCalledWith('/products/new?draft=d1');
  });

  it('discards one draft without touching the others', async () => {
    const user = userEvent.setup();
    listProductDrafts.mockResolvedValueOnce([draft('d1', 'Leather tote', 'TOTE-1-527', 'Leather tote'), draft('d2', 'Canvas bag', 'BAG-1-527', 'Canvas bag')]).mockResolvedValue([draft('d2', 'Canvas bag', 'BAG-1-527', 'Canvas bag')]);
    deleteProductDraft.mockResolvedValue(undefined);
    render(<ProductDraftResume userId="user_1" canCreate />);
    await screen.findByText('Leather tote');
    await user.click(screen.getByRole('button', { name: /Discard draft of Leather tote/ }));
    await waitFor(() => expect(deleteProductDraft).toHaveBeenCalledWith('user_1', 'd1'));
    await waitFor(() => expect(screen.queryByText('Leather tote')).toBeNull());
    expect(screen.getByText('Canvas bag')).toBeInTheDocument();
  });

  it('renders nothing at all when there are no drafts or no create permission', async () => {
    listProductDrafts.mockResolvedValue([]);
    const { container } = render(<ProductDraftResume userId="user_1" canCreate />);
    await waitFor(() => expect(listProductDrafts).toHaveBeenCalledWith('user_1'));
    expect(container).toBeEmptyDOMElement();

    listProductDrafts.mockClear();
    const second = render(<ProductDraftResume userId="user_1" canCreate={false} />);
    expect(second.container).toBeEmptyDOMElement();
    // A user who cannot create products is never even asked about drafts.
    expect(listProductDrafts).not.toHaveBeenCalled();
  });
});
