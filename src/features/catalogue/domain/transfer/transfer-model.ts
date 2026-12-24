/**
 * The in-memory model of a product transfer workbook.
 *
 * Export builds one of these from the database; import parses one out of a
 * workbook. Both directions use the same shape, which is what makes
 * "export then import" a round-trip that can be asserted in a test.
 *
 * The model is deliberately explicit about two different kinds of identifier:
 *
 *   • **workbook-local keys** (`P001`, `V001`, `C002`, …) — relationships inside
 *     the file. Never a database id, stable only within one workbook.
 *   • **database ids** — the actual ids of the exporting system, kept in their
 *     own fields. Import uses them to decide whether a record already exists,
 *     and never as the only way to link rows together.
 */

export type TransferProductStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
export type TransferProductType = 'REGULAR' | 'VARIANT';

export type TransferProduct = {
  /** Workbook-local key, e.g. `P001`. */
  key: string;
  /** Database id from the exporting system, or null when the column was blank. */
  id: string | null;
  title: string;
  slug: string;
  baseSku: string;
  productType: TransferProductType | '';
  status: TransferProductStatus | '';
  categoryId: string | null;
  categoryKey: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandKey: string | null;
  brandName: string | null;
  shortDescription: string | null;
  description: string | null;
  /** Raw TipTap JSON text; parsed and validated on import. */
  shortDescriptionContent: string | null;
  descriptionContent: string | null;
  sellingPrice: string;
  discountPrice: string | null;
  /** Product-level stock-item cost. Only present when costs were exported. */
  currentCost: string | null;
  /** Product-level stock-item barcode (products without variants). */
  barcode: string | null;
  lowStockThreshold: number | null;
  isFeatured: boolean;
  primaryImage: string | null;
  seoTitle: string | null;
  seoDescription: string | null;
  socialTitle: string | null;
  socialDescription: string | null;
  socialImage: string | null;
  weightGrams: number | null;
  productLengthMm: number | null;
  productWidthMm: number | null;
  productHeightMm: number | null;
  capacityMl: number | null;
  strapDropMm: number | null;
  countryOfOrigin: string | null;
  warrantyMonths: number | null;
  warrantyDetails: string | null;
  /** Product-owned size guide JSON. Category guides are never product data. */
  sizeGuideOverride: string | null;
  stockItemId: string | null;
};

export type TransferVariant = {
  key: string;
  id: string | null;
  productKey: string;
  productId: string | null;
  sku: string;
  barcode: string | null;
  label: string;
  sellingPrice: string | null;
  discountPrice: string | null;
  discountDisabled: boolean;
  lowStockThreshold: number | null;
  currentCost: string | null;
  isActive: boolean;
  position: number;
  imageUrl: string | null;
  stockItemId: string | null;
};

export type TransferVariantAttribute = {
  variantKey: string;
  variantId: string | null;
  productKey: string;
  attributeId: string | null;
  attributeKey: string | null;
  attributeName: string | null;
  attributeValueId: string | null;
  attributeValueKey: string | null;
  attributeValue: string | null;
};

export type TransferProductAttribute = {
  productKey: string;
  productId: string | null;
  attributeId: string | null;
  attributeKey: string | null;
  attributeName: string | null;
  imagePriority: number;
  attributeValueId: string | null;
  attributeValueKey: string | null;
  attributeValue: string | null;
  valueImageUrl: string | null;
};

export type TransferCategoryAttribute = {
  productKey: string;
  productId: string | null;
  categoryAttributeId: string | null;
  categoryFieldKey: string | null;
  name: string | null;
  inputType: string | null;
  optionId: string | null;
  optionKey: string | null;
  optionValue: string | null;
  value: string;
};

export type TransferImageRole = 'PRIMARY' | 'GALLERY' | 'VARIANT' | 'ATTRIBUTE_VALUE' | 'SOCIAL' | '';

export type TransferImage = {
  key: string;
  productKey: string;
  productId: string | null;
  role: TransferImageRole;
  position: number;
  url: string;
  alt: string | null;
  variantKey: string | null;
  variantId: string | null;
  attributeValueId: string | null;
  attributeValueKey: string | null;
  embedded: boolean;
  embeddedFormat: string | null;
};

export type TransferSpecification = {
  productKey: string;
  productId: string | null;
  label: string;
  value: string;
  position: number;
};

export type TransferTag = {
  productKey: string;
  productId: string | null;
  label: string;
};

export type TransferCategoryReference = {
  key: string;
  id: string | null;
  name: string;
  slug: string;
  parentId: string | null;
  parentKey: string | null;
  parentName: string | null;
  hierarchy: string | null;
  isActive: boolean;
};

export type TransferBrandReference = {
  key: string;
  id: string | null;
  name: string;
  slug: string;
  isActive: boolean;
};

export type TransferAttributeReference = {
  attributeKey: string | null;
  attributeId: string | null;
  attributeName: string;
  attributeSlug: string;
  supportsImages: boolean;
  attributeIsActive: boolean;
  attributeValueKey: string;
  attributeValueId: string | null;
  attributeValue: string;
  attributeValueSlug: string;
  attributeValueIsActive: boolean;
};

/** Attribute references always carry a value key; the attribute key may be blank. */

export type TransferCategoryFieldReference = {
  fieldKey: string;
  categoryAttributeId: string | null;
  categoryKey: string | null;
  categoryId: string | null;
  categoryName: string | null;
  name: string;
  inputType: string;
  isFilterable: boolean;
  isActive: boolean;
  position: number;
  optionKey: string | null;
  optionId: string | null;
  optionValue: string | null;
};

export type TransferWorkbook = {
  products: TransferProduct[];
  variants: TransferVariant[];
  variantAttributes: TransferVariantAttribute[];
  productAttributes: TransferProductAttribute[];
  categoryAttributes: TransferCategoryAttribute[];
  images: TransferImage[];
  specifications: TransferSpecification[];
  tags: TransferTag[];
  categories: TransferCategoryReference[];
  brands: TransferBrandReference[];
  attributes: TransferAttributeReference[];
  categoryFields: TransferCategoryFieldReference[];
};

export function emptyTransferWorkbook(): TransferWorkbook {
  return {
    products: [],
    variants: [],
    variantAttributes: [],
    productAttributes: [],
    categoryAttributes: [],
    images: [],
    specifications: [],
    tags: [],
    categories: [],
    brands: [],
    attributes: [],
    categoryFields: [],
  };
}
