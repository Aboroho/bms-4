'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { Save, Trash2 } from 'lucide-react';
import { ImagePicker } from '@/components/shared/image-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { FormSection } from '@/features/catalogue/ui/components//form-section';
import { Switch } from '@/components/ui/switch';
import { FormField } from '@/components/shared/form-field';
import { FORM_ACTION_BAR_SPACE, MobileFormActions } from '@/components/shared/mobile-form-actions';
import { FormBanner } from '@/components/shared/form-banner';
import { FormErrorSummary } from '@/components/shared/form-error-summary';
import { applyServerFieldErrors, focusField, focusOnInvalid } from '@/lib/forms/focus';
import { createProductAction, updateProductAction } from '@/features/catalogue/server/actions';
import type { AttributeOption, VariantRow } from '@/features/catalogue/ui/components//variant-matrix';
import { VariantMatrix } from '@/features/catalogue/ui/components//variant-matrix';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/domain/constants';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { generateIdempotencyKey } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

const formSchema = z.object({
  title: z.string().trim().min(2, 'Enter a product title'),
  slug: z.string().trim().max(180).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$|^$/, 'Lowercase letters, numbers and single dashes'),
  baseSku: z.string().trim().min(2, 'Enter a base SKU'),
  productType: z.enum(['REGULAR', 'VARIANT']),
  categoryId: z.string().min(1, 'Choose a category'),
  brandId: z.string(),
  description: z.string(),
  sellingPrice: z.string().min(1, 'Enter a selling price'),
  discountPrice: z.string(),
  lowStockThreshold: z.string(),
  isFeatured: z.boolean(),
  seoTitle: z.string(),
  seoDescription: z.string(),
  shortDescription: z.string(),
  socialTitle: z.string(),
  socialDescription: z.string(),
  socialImage: z.string(),
  baseCost: z.string(),
  unitOfMeasure: z.string(),
  supplierSku: z.string(),
  reorderLevel: z.string(),
  reorderQuantity: z.string(),
  leadTimeDays: z.string(),
  shippingWeightGrams: z.string(),
  packageLengthMm: z.string(),
  packageWidthMm: z.string(),
  packageHeightMm: z.string(),
});
type FormValues = z.infer<typeof formSchema>;

export type ProductFormInitial = {
  id?: string;
  version?: number;
  title: string;
  slug?: string;
  baseSku: string;
  productType: 'REGULAR' | 'VARIANT';
  categoryId: string;
  brandId: string;
  description: string;
  sellingPrice: string;
  discountPrice: string;
  lowStockThreshold: string;
  isFeatured: boolean;
  seoTitle: string;
  seoDescription: string;
  attributeIds: string[];
  /** Product-specific image priority per attribute (lower wins). */
  attributePriorities?: Record<string, number>;
  /** attributeValueId -> photo, restored when editing an existing product. */
  attributeImages?: Record<string, string>;
  shortDescription?: string;
  socialTitle?: string;
  socialDescription?: string;
  socialImage?: string;
  baseCost?: string;
  unitOfMeasure?: string;
  preferredSupplierId?: string;
  supplierSku?: string;
  reorderLevel?: string;
  reorderQuantity?: string;
  leadTimeDays?: string;
  shippingWeightGrams?: string;
  packageLengthMm?: string;
  packageWidthMm?: string;
  packageHeightMm?: string;
  specifications?: Array<{ label: string; value: string }>;
  tags?: string[];
  variants: VariantRow[];
  images: Array<{ url: string; alt?: string }>;
  canEditCost: boolean;
  canCreate: boolean;
};

export function ProductForm({
  initial,
  categories,
  brands,
  attributes,
  suppliers = [],
}: {
  initial: ProductFormInitial;
  categories: Array<{ id: string; name: string; parentId: string | null }>;
  brands: Array<{ id: string; name: string }>;
  attributes: AttributeOption[];
  /** Active suppliers, for the preferred-supplier choice. */
  suppliers?: Array<{ id: string; name: string }>;
}) {
  const router = useRouter();
  const isEdit = Boolean(initial.id);
  /*
   * One definition of "can this be saved", used by the sidebar button and the
   * phone action bar. Two copies of the condition would let one of them offer a
   * submit that the server rejects. This is the original condition, unchanged:
   * disabled only when the person can neither create nor edit.
   */
  const canSubmit = initial.canCreate || isEdit || initial.canEditCost;
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [attributeIds, setAttributeIds] = React.useState<string[]>(initial.attributeIds);
  /*
   * Photos attached to individual attribute values, keyed by attributeValueId.
   * Held as its own map so that regenerating variants (which rebuilds every row)
   * never loses them: the photos belong to the axis values, not to the rows.
   */
  const [attributeImages, setAttributeImages] = React.useState<Record<string, string>>(initial.attributeImages ?? {});
  const [variants, setVariants] = React.useState<VariantRow[]>(initial.variants);
  const [images, setImages] = React.useState(initial.images);
  const [variantError, setVariantError] = React.useState<string | undefined>();
  /* Product-specific attribute image priority, keyed by attribute id. */
  // Read-only here: the priority is edited from the product detail page's
  // attribute-priority dialog, and the form must submit it unchanged.
  const [attributePriorities] = React.useState<Record<string, number>>(initial.attributePriorities ?? {});
  const [specifications, setSpecifications] = React.useState<Array<{ label: string; value: string }>>(initial.specifications ?? []);
  const [tags, setTags] = React.useState(initial.tags ?? []);
  const [tagDraft, setTagDraft] = React.useState('');
  const [preferredSupplierId, setPreferredSupplierId] = React.useState(initial.preferredSupplierId ?? '');
  const [idempotencyKey] = React.useState(() => initial.id ?? generateIdempotencyKey());

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: initial.title,
      slug: initial.slug ?? '',
      baseSku: initial.baseSku,
      productType: initial.productType,
      categoryId: initial.categoryId,
      brandId: initial.brandId || 'none',
      description: initial.description,
      sellingPrice: initial.sellingPrice,
      discountPrice: initial.discountPrice,
      lowStockThreshold: initial.lowStockThreshold,
      isFeatured: initial.isFeatured,
      seoTitle: initial.seoTitle,
      seoDescription: initial.seoDescription,
      shortDescription: initial.shortDescription ?? '',
      socialTitle: initial.socialTitle ?? '',
      socialDescription: initial.socialDescription ?? '',
      socialImage: initial.socialImage ?? '',
      baseCost: initial.baseCost ?? '',
      unitOfMeasure: initial.unitOfMeasure ?? '',
      supplierSku: initial.supplierSku ?? '',
      reorderLevel: initial.reorderLevel ?? '',
      reorderQuantity: initial.reorderQuantity ?? '',
      leadTimeDays: initial.leadTimeDays ?? '',
      shippingWeightGrams: initial.shippingWeightGrams ?? '',
      packageLengthMm: initial.packageLengthMm ?? '',
      packageWidthMm: initial.packageWidthMm ?? '',
      packageHeightMm: initial.packageHeightMm ?? '',
    },
  });

  const title = form.watch('title');
  const productType = form.watch('productType');
  const selectedAxes = attributes.filter((attribute) => attributeIds.includes(attribute.id));
  const [slugManuallyEdited, setSlugManuallyEdited] = React.useState(false);
  const previousTitle = React.useRef(initial.title);

  React.useEffect(() => {
    if (previousTitle.current === title) return;
    previousTitle.current = title;
    if (!slugManuallyEdited) {
      form.setValue('slug', slugifyProductTitle(title), { shouldDirty: true, shouldValidate: true });
    }
  }, [form, slugManuallyEdited, title]);

  const toggleAxis = (attributeId: string) => {
    setAttributeIds((previous) => (previous.includes(attributeId) ? previous.filter((id) => id !== attributeId) : [...previous, attributeId]));
  };

  /** Both uploads and pasted URLs become one product gallery image. */
  const addImageUrl = (url: string | null) => {
    if (!url) return;
    if (images.some((image) => image.url === url)) {
      toast.error('That image is already attached.');
      return;
    }
    if (images.length >= 8) {
      toast.error('You can attach up to 8 images.');
      return;
    }
    setImages((previous) => [...previous, { url }]);
  };

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    setVariantError(undefined);
    if (values.productType === 'VARIANT' && selectedAxes.length > 0 && variants.length === 0) {
      setVariantError('Generate variants from your selected options.');
      return;
    }
    const variantPayload =
      values.productType === 'VARIANT'
        ? variants.length > 0
          ? variants.map((row) => ({
              id: row.id,
              sku: row.sku,
              label: row.label,
              attributeValueIds: row.attributeValueIds,
              /*
               * Empty means inherit, so null is sent — never a copy of the
               * product price, which would silently become an override and stop
               * following the product afterwards.
               */
              sellingPrice: row.sellingPrice.trim() || null,
              discountPrice: row.discountDisabled ? null : row.discountPrice.trim() || null,
              discountDisabled: row.discountDisabled,
              lowStockThreshold: row.lowStockThreshold.trim() === '' ? null : Number(row.lowStockThreshold),
              cost: initial.canEditCost ? row.cost.trim() || null : null,
              imageUrl: row.imageUrl || null,
              isActive: row.isActive,
            }))
          : [
              {
                sku: values.baseSku,
                label: DEFAULT_VARIANT_LABEL,
                attributeValueIds: {},
                sellingPrice: null,
                discountPrice: null,
                discountDisabled: false,
                lowStockThreshold: null,
                cost: null,
                imageUrl: null,
                isActive: true,
              },
            ]
        : [];

    const payload = {
      ...(isEdit ? { productId: initial.id, expectedVersion: initial.version ?? 0 } : {}),
      title: values.title,
      slug: values.slug.trim() || null,
      baseSku: values.baseSku,
      productType: values.productType,
      categoryId: values.categoryId,
      brandId: values.brandId === 'none' ? null : values.brandId,
      description: values.description || null,
      sellingPrice: values.sellingPrice,
      discountPrice: values.discountPrice || null,
      lowStockThreshold: values.lowStockThreshold ? Number(values.lowStockThreshold) : null,
      isFeatured: values.isFeatured,
      primaryImage: images[0]?.url ?? null,
      images: images.map((image) => ({ url: image.url, alt: image.alt })),
      seoTitle: values.seoTitle || null,
      seoDescription: values.seoDescription || null,
      shortDescription: values.shortDescription || null,
      socialTitle: values.socialTitle || null,
      socialDescription: values.socialDescription || null,
      socialImage: values.socialImage.trim() || null,
      /* Only sent when the caller may edit costs; the server enforces it too. */
      ...(initial.canEditCost ? { baseCost: values.baseCost.trim() || null } : {}),
      unitOfMeasure: values.unitOfMeasure.trim() || null,
      preferredSupplierId: preferredSupplierId || null,
      supplierSku: values.supplierSku.trim() || null,
      reorderLevel: values.reorderLevel.trim() === '' ? null : Number(values.reorderLevel),
      reorderQuantity: values.reorderQuantity.trim() === '' ? null : Number(values.reorderQuantity),
      leadTimeDays: values.leadTimeDays.trim() === '' ? null : Number(values.leadTimeDays),
      shippingWeightGrams: values.shippingWeightGrams.trim() === '' ? null : Number(values.shippingWeightGrams),
      packageLengthMm: values.packageLengthMm.trim() === '' ? null : Number(values.packageLengthMm),
      packageWidthMm: values.packageWidthMm.trim() === '' ? null : Number(values.packageWidthMm),
      packageHeightMm: values.packageHeightMm.trim() === '' ? null : Number(values.packageHeightMm),
      specifications,
      tags: tags.map((label) => ({ label })),
      attributePriorities: attributeIds
        .filter((attributeId) => attributePriorities[attributeId] !== undefined)
        .map((attributeId) => ({ attributeId, imagePriority: attributePriorities[attributeId] })),
      attributeIds,
      /*
       * A flat list, including values whose photo was cleared (sent as null) so
       * the server can tell "remove this photo" apart from "said nothing".
       */
      attributeImages: selectedAxes.flatMap((axis) =>
        axis.values.map((value) => ({
          attributeId: axis.id,
          attributeValueId: value.id,
          imageUrl: attributeImages[value.id] ?? null,
        })),
      ),
      variants: variantPayload,
      ...(isEdit ? {} : { idempotencyKey }),
    };

    setPending(true);
    const result = isEdit ? await updateProductAction(payload) : await createProductAction(payload);
    setPending(false);
    if (result.ok) {
      toast.success(isEdit ? 'Product updated.' : 'Product created.');
      router.push(`/products/${result.data.id}`);
      router.refresh();
      return;
    }
    setServerError(result.error);
    if (result.fieldErrors) {
      const formFields: Record<string, string[]> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (field in form.getValues()) {
          formFields[field] = messages;
        } else if (field === 'variants') {
          setVariantError(messages[0]);
        }
      }
      // Server-rejected fields get the same treatment as client validation:
      // message under the input, cursor in the first one.
      applyServerFieldErrors(form, formFields);
      if (Object.keys(formFields).length > 0) toast.error(formFields[Object.keys(formFields)[0]][0]);
    }
  }, focusOnInvalid(form));

  const errorEntries = Object.entries(form.formState.errors).filter(([field]) => field !== 'variants');
  const FIELD_LABELS: Record<string, string> = {
    title: 'Title', slug: 'Slug', baseSku: 'Base SKU', categoryId: 'Category', sellingPrice: 'Selling price',
    discountPrice: 'Discount price', lowStockThreshold: 'Low stock threshold',
    description: 'Description', seoTitle: 'SEO title', seoDescription: 'SEO description',
    shortDescription: 'Short description', baseCost: 'Current cost', unitOfMeasure: 'Unit of measure',
    socialTitle: 'Social title', socialDescription: 'Social description', socialImage: 'Social image',
  };

  return (
    <form onSubmit={onSubmit} className={`space-y-5 ${FORM_ACTION_BAR_SPACE}`} noValidate>
      {serverError ? <FormBanner title="Could not save product" description={serverError} /> : null}
      <FormErrorSummary
        count={errorEntries.length + (variantError ? 1 : 0)}
        fields={errorEntries.map(([field]) => ({ name: field, label: FIELD_LABELS[field] ?? field }))}
        onFieldClick={focusField}
      />
      {variantError && errorEntries.length === 0 ? (
        <FormBanner tone="error" title="Variants need attention" description={variantError} />
      ) : null}

      <div className="grid gap-5 lg:grid-cols-[1fr_340px]">
        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Product details</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <FormField id="title" label="Title" required error={form.formState.errors.title?.message} className="sm:col-span-2">
                <Input id="title" {...form.register('title')} />
              </FormField>
              <FormField
                id="slug"
                label="Slug"
                error={form.formState.errors.slug?.message}
                className="sm:col-span-2"
                hint={
                  slugManuallyEdited
                    ? 'Used in product links and exports. Your manual value is kept when the title changes.'
                    : isEdit
                      ? 'Used in product links and exports. Follows title changes until you edit it manually.'
                      : 'Generated from the title. You can edit it manually at any time.'
                }
              >
                <Input
                  id="slug"
                  placeholder="auto-from-title"
                  className="font-mono text-xs"
                  {...form.register('slug')}
                  onChange={(event) => {
                    setSlugManuallyEdited(true);
                    void form.setValue('slug', event.target.value, { shouldDirty: true, shouldValidate: true });
                  }}
                />
              </FormField>
              <FormField id="productType" label="Product type" required description={isEdit ? 'Type cannot be changed after creation.' : 'Regular: one SKU. Variant: one SKU per variant.'}>
                <Select
                  value={productType}
                  onValueChange={(value) => form.setValue('productType', value as 'REGULAR' | 'VARIANT')}
                  disabled={isEdit}
                >
                  <SelectTrigger id="productType">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="REGULAR">Regular</SelectItem>
                    <SelectItem value="VARIANT">Variant</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="baseSku" label="Base SKU" required error={form.formState.errors.baseSku?.message}>
                <Input id="baseSku" className="font-mono uppercase" {...form.register('baseSku')} />
              </FormField>
              <FormField id="categoryId" label="Category" required error={form.formState.errors.categoryId?.message}>
                <Select value={form.watch('categoryId')} onValueChange={(value) => form.setValue('categoryId', value, { shouldValidate: true })}>
                  <SelectTrigger id="categoryId">
                    <SelectValue placeholder="Choose category" />
                  </SelectTrigger>
                  <SelectContent>
                    {categories.map((category) => (
                      <SelectItem key={category.id} value={category.id}>
                        {category.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="brandId" label="Brand">
                <Select value={form.watch('brandId')} onValueChange={(value) => form.setValue('brandId', value)}>
                  <SelectTrigger id="brandId">
                    <SelectValue placeholder="No brand" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No brand</SelectItem>
                    {brands.map((brand) => (
                      <SelectItem key={brand.id} value={brand.id}>
                        {brand.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField
                id="shortDescription"
                label="Short description"
                hint="One or two lines for cards, search results and the storefront listing."
                className="sm:col-span-2"
              >
                <Textarea id="shortDescription" rows={2} maxLength={400} {...form.register('shortDescription')} />
              </FormField>
              <FormField id="description" label="Description" className="sm:col-span-2">
                <Textarea id="description" rows={5} {...form.register('description')} />
              </FormField>
              <div className="space-y-3 border-t pt-4 sm:col-span-2">
                <div className="flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Product images</p>
                    <p className="text-xs text-muted-foreground">The first image is the base photo inherited by variants.</p>
                  </div>
                  {images.length < 8 ? (
                    <ImagePicker
                      value={null}
                      onChange={addImageUrl}
                      label="product"
                      size="sm"
                      className="shrink-0"
                    />
                  ) : null}
                </div>
                {images.length > 0 ? (
                  <div className="flex flex-wrap gap-2">
                    {images.map((image, index) => (
                      <div key={`${image.url}-${index}`} className="group relative size-20 overflow-hidden rounded-lg border bg-muted">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={image.url} alt={image.alt ?? ''} className="size-full object-cover" />
                        <Button
                          type="button"
                          size="icon-sm"
                          variant="destructive"
                          className="absolute right-0.5 top-0.5 size-6 opacity-0 transition-opacity group-hover:opacity-100 focus:opacity-100"
                          onClick={() => setImages((previous) => previous.filter((_, i) => i !== index))}
                          aria-label={`Remove product image ${index + 1}`}
                        >
                          <Trash2 className="size-3" />
                        </Button>
                        {index === 0 ? (
                          <Badge variant="secondary" className="absolute bottom-0.5 left-0.5 px-1 py-0 text-xs">
                            Primary
                          </Badge>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-muted-foreground">No product images selected.</p>
                )}
                <p className="text-xs text-muted-foreground">JPEG, PNG, WEBP, GIF or AVIF up to 5 MB. Upload a file or paste an image URL.</p>
              </div>
            </CardContent>
          </Card>

          {productType === 'VARIANT' ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">Variants</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <p className="text-sm font-medium">Attributes used for this product</p>
                  <div className="flex flex-wrap gap-1.5">
                    {attributes.map((attribute) => (
                      <button
                        key={attribute.id}
                        type="button"
                        onClick={() => toggleAxis(attribute.id)}
                        aria-pressed={attributeIds.includes(attribute.id)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
                          attributeIds.includes(attribute.id) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-accent'
                        }`}
                      >
                        {attribute.name}
                      </button>
                    ))}
                    {attributes.length === 0 ? <p className="text-sm text-muted-foreground">No attributes configured yet.</p> : null}
                  </div>
                </div>
                <VariantMatrix
                  axes={selectedAxes.map((axis) => ({ id: axis.id, name: axis.name, values: axis.values }))}
                  baseSku={form.watch('baseSku')}
                  defaultPrice={form.watch('sellingPrice')}
                  showCosts={initial.canEditCost}
                  /* Lets each row preview the photo it would inherit. */
                  attributeImages={attributeImages}
                  productImage={images[0]?.url ?? null}
                  initialRows={variants}
                  onChange={(rows) => {
                    setVariants(rows);
                    setVariantError(undefined);
                  }}
                  error={variantError}
                />
                {selectedAxes.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    Without attributes the product is saved with a single “{DEFAULT_VARIANT_LABEL}” variant using the base SKU.
                  </p>
                ) : null}
                {selectedAxes.length > 0 ? (
                  <div className="space-y-3 border-t pt-4">
                    <div>
                      <p className="text-sm font-medium">Attribute images</p>
                      <p className="text-xs text-muted-foreground">
                        Product-specific photos assigned to each value. A variant photo wins, then its attribute photo, then the base product image.
                      </p>
                    </div>
                    {selectedAxes.map((axis) => (
                      <div key={axis.id} className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">{axis.name}</p>
                        <div className="grid gap-2 sm:grid-cols-2">
                          {axis.values.map((value) => (
                            <div key={value.id} className="flex items-center justify-between gap-2 rounded-md border p-2">
                              <span className="min-w-0 flex-1 break-words text-sm">{value.value}</span>
                              <ImagePicker
                                value={attributeImages[value.id]}
                                onChange={(url) =>
                                  setAttributeImages((previous) => {
                                    const next = { ...previous };
                                    if (url) next[value.id] = url;
                                    else delete next[value.id];
                                    return next;
                                  })
                                }
                                label={`${axis.name} ${value.value}`}
                                size="sm"
                                className="shrink-0"
                              />
                            </div>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          <FormSection
            title="Specifications & tags"
            description="Structured facts for this product (material, warranty, care). These belong to the product, not to a variant."
          >
            <div className="space-y-2">
              {specifications.length === 0 ? <p className="text-xs text-muted-foreground">No specifications yet.</p> : null}
              {specifications.map((specification, index) => (
                <div key={index} className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    value={specification.label}
                    onChange={(event) =>
                      setSpecifications((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, label: event.target.value } : row)))
                    }
                    placeholder="Label (e.g. Material)"
                    aria-label={`Specification ${index + 1} label`}
                    maxLength={80}
                  />
                  <Input
                    value={specification.value}
                    onChange={(event) =>
                      setSpecifications((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, value: event.target.value } : row)))
                    }
                    placeholder="Value (e.g. Full-grain leather)"
                    aria-label={`Specification ${index + 1} value`}
                    maxLength={400}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Remove specification ${index + 1}`}
                    onClick={() => setSpecifications((current) => current.filter((_, rowIndex) => rowIndex !== index))}
                  >
                    <Trash2 className="size-4" />
                  </Button>
                </div>
              ))}
              {specifications.length < 30 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setSpecifications((current) => [...current, { label: '', value: '' }])}
                >
                  Add specification
                </Button>
              ) : null}
            </div>
            <div className="space-y-2 border-t pt-3">
              <p className="text-sm font-medium">Tags</p>
              <div className="flex flex-wrap gap-1.5">
                {tags.map((tag) => (
                  <Badge key={tag} variant="outline" className="gap-1">
                    {tag}
                    <button type="button" aria-label={`Remove tag ${tag}`} onClick={() => setTags((current) => current.filter((entry) => entry !== tag))}>
                      <Trash2 className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
              <div className="flex gap-2">
                <Input
                  value={tagDraft}
                  onChange={(event) => setTagDraft(event.target.value)}
                  placeholder="e.g. new-arrival"
                  aria-label="New tag"
                  maxLength={60}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    const label = tagDraft.trim();
                    if (!label) return;
                    setTags((current) => (current.includes(label) ? current : [...current, label]));
                    setTagDraft('');
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={!tagDraft.trim() || tags.length >= 20}
                  onClick={() => {
                    const label = tagDraft.trim();
                    if (!label) return;
                    setTags((current) => (current.includes(label) ? current : [...current, label]));
                    setTagDraft('');
                  }}
                >
                  Add tag
                </Button>
              </div>
            </div>
          </FormSection>

          <FormSection
            title="Replenishment & shipping"
            description="Used by purchasing suggestions, price tags and the shipping weight the storefront shows."
          >
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="unitOfMeasure" label="Unit of measure" hint="pcs, pair, kg…">
                <Input id="unitOfMeasure" maxLength={20} {...form.register('unitOfMeasure')} />
              </FormField>
              <FormField id="preferredSupplierId" label="Preferred supplier">
                <Select value={preferredSupplierId || 'none'} onValueChange={(value) => setPreferredSupplierId(value === 'none' ? '' : value)}>
                  <SelectTrigger id="preferredSupplierId">
                    <SelectValue placeholder="No preferred supplier" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No preferred supplier</SelectItem>
                    {suppliers.map((supplier) => (
                      <SelectItem key={supplier.id} value={supplier.id}>
                        {supplier.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField id="supplierSku" label="Supplier SKU">
                <Input id="supplierSku" className="font-mono" maxLength={120} {...form.register('supplierSku')} />
              </FormField>
              <FormField id="leadTimeDays" label="Lead time (days)">
                <Input id="leadTimeDays" inputMode="numeric" className="text-right tabular-nums" {...form.register('leadTimeDays')} />
              </FormField>
              <FormField id="reorderLevel" label="Reorder level">
                <Input id="reorderLevel" inputMode="numeric" className="text-right tabular-nums" {...form.register('reorderLevel')} />
              </FormField>
              <FormField id="reorderQuantity" label="Reorder quantity">
                <Input id="reorderQuantity" inputMode="numeric" className="text-right tabular-nums" {...form.register('reorderQuantity')} />
              </FormField>
              <FormField id="shippingWeightGrams" label="Shipping weight (g)">
                <Input id="shippingWeightGrams" inputMode="numeric" className="text-right tabular-nums" {...form.register('shippingWeightGrams')} />
              </FormField>
              <div className="grid grid-cols-3 gap-2 sm:col-span-2">
                <FormField id="packageLengthMm" label="Length (mm)">
                  <Input id="packageLengthMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('packageLengthMm')} />
                </FormField>
                <FormField id="packageWidthMm" label="Width (mm)">
                  <Input id="packageWidthMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('packageWidthMm')} />
                </FormField>
                <FormField id="packageHeightMm" label="Height (mm)">
                  <Input id="packageHeightMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('packageHeightMm')} />
                </FormField>
              </div>
            </div>
          </FormSection>
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Pricing</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <FormField id="sellingPrice" label="Selling price (৳)" required error={form.formState.errors.sellingPrice?.message}>
                <Input id="sellingPrice" inputMode="decimal" className="text-right tabular-nums" {...form.register('sellingPrice')} />
              </FormField>
              <FormField
                id="discountPrice"
                label="Discount price (৳)"
                hint="Optional. Must be lower than the selling price."
                error={form.formState.errors.discountPrice?.message}
              >
                <Input id="discountPrice" inputMode="decimal" className="text-right tabular-nums" {...form.register('discountPrice')} />
              </FormField>
              {initial.canEditCost ? (
                <>
                  <FormField
                    id="baseCost"
                    label={productType === 'REGULAR' ? 'Current cost (৳)' : 'Default cost (৳)'}
                    hint={
                      productType === 'REGULAR'
                        ? 'The one authoritative cost of this product. Receipts and orders keep their own snapshots.'
                        : 'Optional starting cost for the Default variant. Variant costs are set in the variant grid.'
                    }
                  >
                    <Input id="baseCost" inputMode="decimal" className="text-right tabular-nums" {...form.register('baseCost')} />
                  </FormField>
                  <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground sm:col-span-2">
                    Changing a cost writes no stock movement and never re-prices past orders or purchase receipts.
                  </p>
                </>
              ) : (
                <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">Cost fields are hidden for your role.</p>
              )}
              <FormField id="lowStockThreshold" label="Low stock threshold" hint="Overrides the global threshold for this product.">
                <Input id="lowStockThreshold" inputMode="numeric" className="text-right tabular-nums" {...form.register('lowStockThreshold')} />
              </FormField>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Visibility</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-medium">Featured product</p>
                  <p className="text-xs text-muted-foreground">Highlighted on reports and pickers.</p>
                </div>
                <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                  <Switch checked={form.watch('isFeatured')} onCheckedChange={(checked) => form.setValue('isFeatured', checked)} aria-label="Featured product" />
                </label>
              </div>
              <FormField id="seoTitle" label="SEO title">
                <Input id="seoTitle" {...form.register('seoTitle')} />
              </FormField>
              <FormField id="seoDescription" label="SEO description">
                <Textarea id="seoDescription" rows={3} {...form.register('seoDescription')} />
              </FormField>
            </CardContent>
          </Card>

          <FormSection title="Social sharing" description="What a link preview shows. Empty fields fall back to the SEO values on most storefronts.">
            <FormField id="socialTitle" label="Social title">
              <Input id="socialTitle" maxLength={200} {...form.register('socialTitle')} />
            </FormField>
            <FormField id="socialDescription" label="Social description">
              <Textarea id="socialDescription" rows={3} maxLength={400} {...form.register('socialDescription')} />
            </FormField>
            <FormField id="socialImage" label="Social image URL">
              <Input id="socialImage" className="font-mono text-xs" {...form.register('socialImage')} />
            </FormField>
          </FormSection>

          <div className="hidden flex-col gap-2 lg:flex">
            <Button type="submit" loading={pending} disabled={!canSubmit}>
              <Save className="size-4" /> {isEdit ? 'Save changes' : 'Create product'}
            </Button>
            <Button type="button" variant="outline" onClick={() => router.back()}>
              Cancel
            </Button>
          </div>
        </div>
      </div>

      {/*
       * The catalogue form is the longest in the app — details, pricing, images,
       * the variant matrix and attribute photos. Its save button sat at the end
       * of all of that, so on a phone it was a full screen below the last field.
       */}
      <MobileFormActions>
        <Button type="button" variant="outline" onClick={() => router.back()} className="shrink-0">
          Cancel
        </Button>
        <Button type="submit" loading={pending} disabled={!canSubmit} className="min-w-0 flex-1">
          <Save className="size-4" /> {isEdit ? 'Save changes' : 'Create product'}
        </Button>
      </MobileFormActions>
    </form>
  );
}
