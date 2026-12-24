/**
 * The resolved import plan: what the workbook means once it has been matched
 * against this database.
 *
 * Building a plan is a read-only operation — it never writes anything. The
 * preview is rendered from it, and the commit executes exactly the plan the
 * user saw (the preview token binds the two together).
 *
 * Every decision the importer makes about identity is recorded here, so the
 * preview can show it and the result can report it: reuse this category,
 * create that brand, skip this product because it already exists, refuse this
 * one because its variant id belongs to another product.
 */

export type IssueSeverity = 'error' | 'warning' | 'info';

export type ImportIssue = {
  severity: IssueSeverity;
  /** Workbook-local key of the affected product, when the issue is product-specific. */
  productKey: string | null;
  /** Machine-readable reason, e.g. `SKU_CONFLICT`. */
  code: string;
  /** Plain-language message for the preview. Never a raw database error. */
  message: string;
  /** How the user can resolve it, when it is resolvable. */
  resolution?: ImportResolutionOption;
};

export type ImportResolutionOption = {
  kind: 'RENAME_SKU' | 'REGENERATE_BARCODE' | 'MAP_CATEGORY' | 'MAP_BRAND' | 'MAP_ATTRIBUTE' | 'MAP_ATTRIBUTE_VALUE' | 'CREATE_CATEGORY' | 'CREATE_BRAND' | 'SKIP_PRODUCT';
  label: string;
  /** The key the resolution applies to, so the UI can send it back verbatim. */
  targetKey: string;
  /** For map-to-existing resolutions: the candidates to choose from. */
  choices?: Array<{ id: string; label: string }>;
  /** For a suggested SKU rename. */
  suggested?: string;
};

/** What will happen to one product when the import is committed. */
export type PlannedProductOutcome = 'IMPORT' | 'SKIP_EXISTS' | 'SKIP_REQUESTED' | 'BLOCKED';

export type PlannedProduct = {
  key: string;
  sourceId: string | null;
  title: string;
  baseSku: string;
  productType: 'REGULAR' | 'VARIANT' | '';
  outcome: PlannedProductOutcome;
  /** Why it will be skipped or blocked. */
  reason: string | null;
  /** Resolved target category (existing, mapped, or to be created). */
  category: PlannedReference;
  brand: PlannedReference | null;
  variants: PlannedVariant[];
  imageCount: number;
  specificationCount: number;
  tagCount: number;
  categoryAttributeCount: number;
  /** Anything that will happen to this product that the user should see. */
  issues: ImportIssue[];
};

export type ReferenceAction = 'REUSE' | 'CREATE' | 'MAP' | 'MISSING' | 'CONFLICT';

export type PlannedReference = {
  action: ReferenceAction;
  /** The id in the target database once the import has run (REUSE/MAP only). */
  targetId: string | null;
  /** The id the workbook supplied, if any. */
  sourceId: string | null;
  name: string;
  slug: string;
  /** True when creating it needs a permission the caller may not hold. */
  requiresPermission?: 'catalog.categories.manage' | 'catalog.brands.manage' | 'catalog.attributes.manage';
  message?: string;
  /** How the user can resolve this reference, when it is resolvable. */
  resolutionFor?: ImportResolutionOption;
};

export type PlannedVariant = {
  key: string;
  sourceId: string | null;
  sku: string;
  label: string;
  /** REUSE is never valid for a variant — an existing variant is a conflict. */
  action: 'CREATE' | 'CONFLICT' | 'BLOCKED';
  reason: string | null;
  barcode: { value: string | null; action: 'SUPPLIED' | 'GENERATE' | 'REGENERATE'; reason?: string };
  attributeValueIds: Record<string, string>;
  cost: string | null;
};

export type PlannedImage = {
  key: string;
  productKey: string;
  role: string;
  url: string;
  /** Whether the binary was embedded in the workbook. */
  embedded: boolean;
  /** Set when an embedded binary exists and will be stored as a new upload. */
  willUpload: boolean;
  alt: string | null;
  variantKey: string | null;
  attributeValueId: string | null;
  position: number;
  /** Reported when the image cannot be carried over. */
  problem: string | null;
};

export type ImportPlan = {
  products: PlannedProduct[];
  images: PlannedImage[];
  issues: ImportIssue[];
  /** Catalogue definitions the workbook references. */
  categories: Array<PlannedReference & { key: string; parentKey: string | null; parentId: string | null; hierarchy: string | null }>;
  brands: Array<PlannedReference & { key: string }>;
  attributes: Array<{ key: string; sourceId: string | null; name: string; action: ReferenceAction; targetId: string | null; message?: string }>;
  attributeValues: Array<{ key: string; sourceId: string | null; attributeKey: string | null; value: string; action: ReferenceAction; targetId: string | null; message?: string }>;
  categoryFields: Array<{
    key: string;
    sourceId: string | null;
    name: string;
    categoryId: string | null;
    action: ReferenceAction;
    targetId: string | null;
    options: Array<{ key: string | null; sourceId: string | null; value: string; targetId: string | null }>;
    message?: string;
  }>;
  summary: {
    total: number;
    toImport: number;
    skippedExisting: number;
    skippedRequested: number;
    blocked: number;
    errors: number;
    warnings: number;
    categoriesToCreate: number;
    brandsToCreate: number;
    imagesToUpload: number;
    imagesWithProblems: number;
  };
};

/** Per-product outcome reported after the import has run. */
export type ProductImportResult = {
  key: string;
  title: string;
  baseSku: string;
  status: 'IMPORTED' | 'SKIPPED' | 'FAILED';
  productId: string | null;
  slug: string | null;
  variantCount: number;
  message: string;
};

export type ImportResult = {
  imported: ProductImportResult[];
  skipped: ProductImportResult[];
  failed: ProductImportResult[];
  createdDefinitions: { categories: number; brands: number; attributes: number };
  uploadedImages: number;
  summary: { total: number; imported: number; skipped: number; failed: number };
};
