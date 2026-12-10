'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ImagePlus, Loader2, Save, Trash2 } from 'lucide-react';
import { ImagePicker, uploadImages } from '@/components/shared/image-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { FormField } from '@/components/shared/form-field';
import { FORM_ACTION_BAR_SPACE, MobileFormActions } from '@/components/shared/mobile-form-actions';
import { FormBanner } from '@/components/shared/form-banner';
import { FormErrorSummary } from '@/components/shared/form-error-summary';
import { applyServerFieldErrors, focusField, focusOnInvalid } from '@/lib/forms/focus';
import { createProductAction, updateProductAction } from '@/features/catalogue/actions';
import type { AttributeOption, VariantRow } from '@/features/catalogue/components/variant-matrix';
import { VariantMatrix } from '@/features/catalogue/components/variant-matrix';
import { DEFAULT_VARIANT_LABEL } from '@/features/catalogue/constants';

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
  purchaseCost: z.string(),
  lowStockThreshold: z.string(),
  isFeatured: z.boolean(),
  seoTitle: z.string(),
  seoDescription: z.string(),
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
  purchaseCost: string;
  lowStockThreshold: string;
  isFeatured: boolean;
  seoTitle: string;
  seoDescription: string;
  attributeIds: string[];
  /** attributeValueId -> photo, restored when editing an existing product. */
  attributeImages?: Record<string, string>;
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
}: {
  initial: ProductFormInitial;
  categories: Array<{ id: string; name: string; parentId: string | null }>;
  brands: Array<{ id: string; name: string }>;
  attributes: AttributeOption[];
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
  const [uploading, setUploading] = React.useState(false);
  const [variantError, setVariantError] = React.useState<string | undefined>();
  const [idempotencyKey] = React.useState(() => initial.id ?? (typeof crypto !== 'undefined' ? crypto.randomUUID() : String(Date.now())));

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
      purchaseCost: initial.purchaseCost,
      lowStockThreshold: initial.lowStockThreshold,
      isFeatured: initial.isFeatured,
      seoTitle: initial.seoTitle,
      seoDescription: initial.seoDescription,
    },
  });

  const productType = form.watch('productType');
  const selectedAxes = attributes.filter((attribute) => attributeIds.includes(attribute.id));

  const toggleAxis = (attributeId: string) => {
    setAttributeIds((previous) => (previous.includes(attributeId) ? previous.filter((id) => id !== attributeId) : [...previous, attributeId]));
  };

  /**
   * Uploads — or, via "Add by URL", links — more images. Both routes converge on
   * a URL, so the rest of the form never needs to know which was used.
   */
  const uploadImage = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    setUploading(true);
    try {
      const urls = await uploadImages(files, { current: images.length, limit: 8 });
      if (urls.length > 0) setImages((previous) => [...previous, ...urls.map((url) => ({ url }))]);
    } finally {
      setUploading(false);
    }
  };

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
              sellingPrice: row.sellingPrice || values.sellingPrice,
              purchaseCost: initial.canEditCost ? row.purchaseCost || null : null,
              imageUrl: row.imageUrl || null,
              isActive: row.isActive,
            }))
          : [
              {
                sku: values.baseSku,
                label: DEFAULT_VARIANT_LABEL,
                attributeValueIds: {},
                sellingPrice: values.sellingPrice,
                purchaseCost: initial.canEditCost ? values.purchaseCost || null : null,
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
      purchaseCost: initial.canEditCost ? values.purchaseCost || null : null,
      lowStockThreshold: values.lowStockThreshold ? Number(values.lowStockThreshold) : null,
      isFeatured: values.isFeatured,
      primaryImage: images[0]?.url ?? null,
      images: images.map((image) => ({ url: image.url, alt: image.alt })),
      seoTitle: values.seoTitle || null,
      seoDescription: values.seoDescription || null,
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
    discountPrice: 'Discount price', purchaseCost: 'Purchase cost', lowStockThreshold: 'Low stock threshold',
    description: 'Description', seoTitle: 'SEO title', seoDescription: 'SEO description',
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
                  isEdit
                    ? 'The address of the product page. Changing it does not break existing links to the product in this app.'
                    : 'Leave blank to build it from the title. Used in product links and exports.'
                }
              >
                <Input id="slug" placeholder="auto-from-title" className="font-mono text-xs" {...form.register('slug')} />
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
              <FormField id="description" label="Description" className="sm:col-span-2">
                <Textarea id="description" rows={4} {...form.register('description')} />
              </FormField>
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
              </CardContent>
            </Card>
          ) : null}

          {/*
            Attribute photos. Setting the picture of "Red" once covers every Red
            variant, and a variant that has its own photo still wins — so these
            are the middle rung of the inheritance ladder, not a replacement for
            per-variant images.
          */}
          {productType === 'VARIANT' && selectedAxes.length > 0 ? (
            <Card>
              <CardHeader className="pb-2">
                <CardTitle className="text-base">Attribute images</CardTitle>
                <p className="text-xs text-muted-foreground">
                  Optional. A variant without its own photo uses the photo of its attribute value, then the product image.
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                {selectedAxes.map((axis) => (
                  <div key={axis.id} className="space-y-2">
                    <p className="text-sm font-medium">{axis.name}</p>
                    <div className="grid gap-2 sm:grid-cols-2">
                      {axis.values.map((value) => (
                        <div key={value.id} className="flex items-center justify-between gap-2 rounded-md border p-2">
                          <span className="min-w-0 truncate text-sm">{value.value}</span>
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
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}

          <Card>
            <CardHeader>
              <CardTitle className="text-base">Images</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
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
                      aria-label="Remove image"
                    >
                      <Trash2 className="size-3" />
                    </Button>
                    {index === 0 ? (
                      <Badge variant="secondary" className="absolute bottom-0.5 left-0.5 px-1 py-0 text-[9px]">
                        Primary
                      </Badge>
                    ) : null}
                  </div>
                ))}
                {images.length < 8 ? (
                  <>
                    <label className="flex size-20 cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed text-xs text-muted-foreground hover:bg-accent">
                      {uploading ? <Loader2 className="size-4 animate-spin" /> : <ImagePlus className="size-4" />}
                      <span>Upload</span>
                      <input
                        type="file"
                        accept="image/*"
                        className="sr-only"
                        onChange={(event) => uploadImage(event.target.files)}
                        disabled={uploading}
                      />
                    </label>
                    {/* Same two routes as every other image slot in the app. */}
                    <div className="[&_button]:size-20 [&_button]:flex-col [&_button]:gap-1 [&_button]:text-xs">
                      <ImagePicker
                        value={null}
                        onChange={addImageUrl}
                        label="Product image"
                        urlLabel="Add by URL"
                        disabled={uploading}
                      />
                    </div>
                  </>
                ) : null}
              </div>
              <p className="text-xs text-muted-foreground">JPEG, PNG, WEBP, GIF or AVIF up to 5 MB each, or link an image by URL. First image is the primary image.</p>
            </CardContent>
          </Card>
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
                <FormField
                  id="purchaseCost"
                  label="Purchase cost (৳)"
                  hint="Manual only. Orders and receipts never change this automatically."
                  error={form.formState.errors.purchaseCost?.message}
                >
                  <Input id="purchaseCost" inputMode="decimal" className="text-right tabular-nums" {...form.register('purchaseCost')} />
                </FormField>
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
                <Switch checked={form.watch('isFeatured')} onCheckedChange={(checked) => form.setValue('isFeatured', checked)} aria-label="Featured product" />
              </div>
              <FormField id="seoTitle" label="SEO title">
                <Input id="seoTitle" {...form.register('seoTitle')} />
              </FormField>
              <FormField id="seoDescription" label="SEO description">
                <Textarea id="seoDescription" rows={3} {...form.register('seoDescription')} />
              </FormField>
            </CardContent>
          </Card>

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
