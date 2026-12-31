'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { toast } from 'sonner';
import { ChevronDown, Save, Trash2 } from 'lucide-react';
import { ImagePicker } from '@/components/shared/image-picker';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { manualBarcodeFieldError } from '@/lib/barcode-format';
import { FormSection } from '@/features/catalogue/ui/components/form-section';
import { Switch } from '@/components/ui/switch';
import { FieldRow, FormField } from '@/components/shared/form-field';
import { FORM_ACTION_BAR_SPACE_ALWAYS, MobileFormActions } from '@/components/shared/mobile-form-actions';
import { FormBanner } from '@/components/shared/form-banner';
import { FormErrorSummary } from '@/components/shared/form-error-summary';
import { applyServerFieldErrors, focusField, focusOnInvalid } from '@/lib/forms/focus';
import { createProductAction, updateProductAction } from '@/features/catalogue/server/actions';
import type { AttributeOption, VariantRow } from '@/features/catalogue/ui/components/variant-matrix';
import { VariantMatrix } from '@/features/catalogue/ui/components/variant-matrix';
import { ProductMediaManager } from '@/features/catalogue/ui/components/product-media-manager';
import { RichTextEditor } from '@/features/catalogue/ui/components/rich-text-editor';
import { SeoPreview } from '@/features/catalogue/ui/components/seo-preview';
import {
  CategoryAttributesAndSizeGuide,
  type SizeGuideOverride,
} from '@/features/catalogue/ui/components/product-details-section';
import { DEFAULT_VARIANT_LABEL, MAX_IMAGES_PER_PRODUCT } from '@/features/catalogue/domain/constants';
import { duplicateVariantSku, type ProductDraft } from '@/features/catalogue/domain/product-draft';
import { deleteProductDraft, saveProductDraft } from '@/features/catalogue/ui/drafts/product-draft-store';
import { MAX_SHORT_DESCRIPTION_LENGTH } from '@/features/catalogue/domain/rich-content';
import { slugifyProductTitle } from '@/features/catalogue/domain/slug';
import { cn, generateIdempotencyKey } from '@/lib/utils';

/**
 * The product create/edit form, organized into the ordered catalogue
 * sections: 1 Basic information · 2 Primary image and gallery · 3 Short and
 * long descriptions · 4 Variants and options (with the stock alert) · 5 Pricing
 * · 6 Product attributes, specifications and size guide (with the additional
 * information) · 7 SEO and social metadata.
 *
 * Every section is collapsible and renders through the single FormSection
 * component, so spacing and behaviour are identical everywhere. On desktop a
 * sticky section navigation sits on the left and opens + scrolls to the
 * chosen section; on phones the navigation is hidden and the form remains a
 * single comfortable column.
 *
 * Business rules (primary-image handling, rich-description rendering and
 * sanitization, attribute/size-guide validation, variant-deletion protection,
 * the 400-character short-description limit) live in the catalogue
 * domain/application layers — this component only collects input and forwards
 * it. The server enforces every rule again regardless of what the client
 * sends.
 */

const formSchema = z.object({
  title: z.string().trim().min(2, 'Enter a product title'),
  slug: z.string().trim().max(180).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$|^$/, 'Lowercase letters, numbers and single dashes'),
  baseSku: z.string().trim().min(2, 'Enter a base SKU'),
  /**
   * Manual barcode for the REGULAR product's stock item. Kept as a string —
   * never a number. Blank means "generate automatically" on create and
   * "keep the assigned barcode" on edit; a value is validated here for a
   * useful early error and re-validated server-side (format, check digit,
   * cross-table uniqueness). Changing an assigned barcode asks for
   * confirmation before the save goes through.
   */
  barcode: z.string().trim().max(13),
  productType: z.enum(['REGULAR', 'VARIANT']),
  categoryId: z.string().min(1, 'Choose a category'),
  brandId: z.string(),
  sellingPrice: z.string().min(1, 'Enter a selling price'),
  discountPrice: z.string(),
  lowStockThreshold: z.string(),
  isFeatured: z.boolean(),
  seoTitle: z.string(),
  seoDescription: z.string(),
  socialTitle: z.string(),
  socialDescription: z.string(),
  socialImage: z.string(),
  baseCost: z.string(),
  // Customer-facing details (informational).
  weightGrams: z.string(),
  productLengthMm: z.string(),
  productWidthMm: z.string(),
  productHeightMm: z.string(),
  capacityMl: z.string(),
  strapDropMm: z.string(),
  countryOfOrigin: z.string().trim().max(80),
  warrantyMonths: z.string(),
  warrantyDetails: z.string().trim().max(500),
});
type FormValues = z.infer<typeof formSchema>;

export type ProductFormInitial = {
  id?: string;
  version?: number;
  title: string;
  slug?: string;
  baseSku: string;
  /** The REGULAR product's assigned stock-item barcode (edit only; null when none). */
  barcode?: string | null;
  productType: 'REGULAR' | 'VARIANT';
  categoryId: string;
  brandId: string;
  description: string;
  /** Stored TipTap JSON document, when the product has rich long content. */
  descriptionContent?: unknown;
  /** Stored TipTap JSON document, when the product has rich short content. */
  shortDescriptionContent?: unknown;
  sellingPrice: string;
  discountPrice: string;
  lowStockThreshold: string;
  isFeatured: boolean;
  seoTitle: string;
  seoDescription: string;
  attributeIds: string[];
  /** The persisted per-attribute value selection (exact generation subset). */
  attributeValueSelection?: Record<string, string[]>;
  /** Product-specific image priority per attribute (lower wins). */
  attributePriorities?: Record<string, number>;
  /** attributeValueId -> photo, restored when editing an existing product. */
  attributeImages?: Record<string, string>;
  /** Legacy plain-text short description (kept for cards/search and as the editor's starting point). */
  shortDescription?: string;
  socialTitle?: string;
  socialDescription?: string;
  socialImage?: string;
  baseCost?: string;
  /** Actual product weight in grams (informational). */
  weightGrams?: string;
  /** Customer-facing dimensions. */
  productLengthMm?: string;
  productWidthMm?: string;
  productHeightMm?: string;
  capacityMl?: string;
  strapDropMm?: string;
  countryOfOrigin?: string;
  warrantyMonths?: string;
  warrantyDetails?: string;
  /** categoryAttributeId -> value, restored when editing. */
  categoryAttributeValues?: Record<string, string>;
  /** Stored product-level size-guide override. */
  sizeGuideOverride?: SizeGuideOverride;
  /** The explicit primary image (null/absent = none selected). */
  primaryImage?: string | null;
  specifications?: Array<{ label: string; value: string }>;
  tags?: string[];
  /**
   * Create-time status. Only a duplication draft sets this: a duplicated
   * product is created INACTIVE, exactly as the old server-side duplicate did.
   */
  status?: 'ACTIVE' | 'INACTIVE';
  variants: VariantRow[];
  images: Array<{ url: string; alt?: string | null }>;
  canEditCost: boolean;
  canCreate: boolean;
  /** May manage the category's reusable attribute definitions. */
  canManageAttributes?: boolean;
  /** May manage the category's reusable size guide. */
  canManageSizeGuide?: boolean;
  /**
   * Browser-only duplication draft this form was opened with, if any. The form
   * autosaves back to it and removes it only after the product is created.
   */
  draft?: ProductDraft | null;
  /** Signed-in user's id, used to namespace draft storage. */
  userId?: string;
};

/** The ordered form sections, shared by the sections themselves and the navigation. */
const SECTIONS = [
  { id: 'basic', number: 1, title: 'Basic information', description: 'Identity and classification of the product.' },
  { id: 'media', number: 2, title: 'Primary image and gallery', description: 'One explicit primary image plus an ordered gallery. Never chosen automatically.' },
  { id: 'descriptions', number: 3, title: 'Short and long descriptions', description: 'A formatted short summary for the product page plus the full formatted description.' },
  { id: 'variants', number: 4, title: 'Variants and options', description: 'Purchasable options (e.g. Size, Colour), the generated variants with their own SKUs, and the stock alert.' },
  { id: 'pricing', number: 5, title: 'Pricing', description: 'Base prices for the product. Variant price overrides are edited in section 4.' },
  { id: 'attributes', number: 6, title: 'Product attributes, specifications and size guide', description: 'Additional information about the product — separate from variants and pricing.' },
  { id: 'seo', number: 7, title: 'SEO and social metadata', description: 'How the product appears in search results and link previews. Empty fields fall back to the product’s own title and description.' },
] as const;
type SectionId = (typeof SECTIONS)[number]['id'];

/** Sections that start open: the everyday flow stays one scroll away. */
const DEFAULT_OPEN: Record<SectionId, boolean> = {
  basic: true,
  media: false,
  descriptions: true,
  variants: true,
  pricing: true,
  attributes: false,
  seo: false,
};

/** Collapsible sub-block for advanced / infrequent fields inside a section. */
function AdvancedBlock({ title, description, children, defaultOpen = false }: { title: string; description?: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <Collapsible open={open} onOpenChange={setOpen} className="rounded-lg border">
      <CollapsibleTrigger className="flex w-full items-center gap-2 p-3 text-left">
        <ChevronDown className={`size-4 shrink-0 text-muted-foreground transition-transform ${open ? '' : '-rotate-90'}`} />
        <span>
          <span className="block text-sm font-medium">{title}</span>
          {description ? <span className="block text-xs text-muted-foreground">{description}</span> : null}
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="space-y-4 border-t p-3">{children}</div>
      </CollapsibleContent>
    </Collapsible>
  );
}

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
   * Duplication drafts live only in this browser. `draftId` is set when the
   * form was opened from a draft; it is autosaved while editing, kept when the
   * save fails, and deleted only once the product actually exists.
   */
  const [draft] = React.useState<ProductDraft | null>(initial.draft ?? null);
  const draftId = draft?.draftId ?? null;
  const draftUserId = initial.userId ?? draft?.userId ?? '';
  const [draftSavedAt, setDraftSavedAt] = React.useState<string | null>(draft?.updatedAt ?? null);
  const draftEnabled = Boolean(draftId && draftUserId && !isEdit);
  /*
   * One definition of "can this be saved", used by the desktop button and the
   * phone action bar. Disabled only when the person can neither create nor
   * edit — the server re-checks every permission on submit.
   */
  const canSubmit = initial.canCreate || isEdit || initial.canEditCost;
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const [openSections, setOpenSections] = React.useState<Record<SectionId, boolean>>({ ...DEFAULT_OPEN });
  const [attributeIds, setAttributeIds] = React.useState<string[]>(initial.attributeIds);
  /*
   * Photos attached to individual attribute values, keyed by attributeValueId.
   * Held as its own map so that regenerating variants (which rebuilds every
   * row) never loses them: the photos belong to the axis values, not to the
   * rows. The inheritance priority (variant -> attribute -> product) is
   * unchanged from before.
   */
  const [attributeImages, setAttributeImages] = React.useState<Record<string, string>>(initial.attributeImages ?? {});
  const [variants, setVariants] = React.useState<VariantRow[]>(initial.variants.filter((row) => !row.hidden));
  /*
   * Hidden variants: deselected while carrying an assigned barcode. They stay
   * out of the payload (so the server keeps them hidden) and render in the
   * matrix's collapsed hidden section; restoring moves a row back into the
   * payload with its original identity.
   */
  const [hiddenVariants, setHiddenVariants] = React.useState<VariantRow[]>(initial.variants.filter((row) => row.hidden));
  /*
   * The persisted per-attribute value selection (generation subset), kept in
   * sync with the matrix via onSelectionChange so a save persists the exact
   * choices — including values selected but not yet used by any variant.
   */
  const [attributeValueSelection, setAttributeValueSelection] = React.useState<Record<string, string[]>>(initial.attributeValueSelection ?? {});
  /* Field-level barcode error surfaced by the server (form has no RHF key for it). */
  const [barcodeError, setBarcodeError] = React.useState<string | undefined>();
  /*
   * Barcode replacements pending confirmation: collected at submit time and
   * shown old -> new before the save proceeds. A normal Save never silently
   * changes an assigned barcode.
   */
  const [barcodeChange, setBarcodeChange] = React.useState<Array<{ label: string; from: string; to: string }> | null>(null);
  /* Explicit primary + ordered gallery. Never auto-derived from each other. */
  const [primaryImage, setPrimaryImage] = React.useState<string | null>(initial.primaryImage ?? null);
  const [images, setImages] = React.useState<Array<{ url: string; alt?: string | null }>>(initial.images);
  /* Rich description documents (TipTap JSON); null = no rich content. */
  const [descriptionContent, setDescriptionContent] = React.useState<unknown>((initial.descriptionContent as unknown) ?? null);
  const [shortDescriptionContent, setShortDescriptionContent] = React.useState<unknown>((initial.shortDescriptionContent as unknown) ?? null);
  /* Live plain-text of the rich short description (limit + SEO preview). */
  const [shortDescriptionText, setShortDescriptionText] = React.useState(initial.shortDescription ?? '');
  const [shortDescriptionError, setShortDescriptionError] = React.useState<string | undefined>();
  /* Category-scoped product attribute values, keyed by definition id. */
  const [categoryAttributeValues, setCategoryAttributeValues] = React.useState<Record<string, string>>(initial.categoryAttributeValues ?? {});
  /* Product-level size-guide override; null = inherit the category guide. */
  const [sizeGuideOverride, setSizeGuideOverride] = React.useState<SizeGuideOverride>(initial.sizeGuideOverride ?? null);
  const [variantError, setVariantError] = React.useState<string | undefined>();
  /* Product-specific attribute image priority, keyed by attribute id. */
  // Read-only here: the priority is edited from the product detail page's
  // attribute-priority dialog, and the form must submit it unchanged.
  const [attributePriorities] = React.useState<Record<string, number>>(initial.attributePriorities ?? {});
  const [specifications, setSpecifications] = React.useState<Array<{ label: string; value: string }>>(initial.specifications ?? []);
  const [tags, setTags] = React.useState(initial.tags ?? []);
  const [tagDraft, setTagDraft] = React.useState('');
  const [idempotencyKey] = React.useState(() => initial.id ?? initial.draft?.idempotencyKey ?? generateIdempotencyKey());

  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      title: initial.title,
      slug: initial.slug ?? '',
      baseSku: initial.baseSku,
      barcode: initial.barcode ?? '',
      productType: initial.productType,
      categoryId: initial.categoryId,
      brandId: initial.brandId || 'none',
      sellingPrice: initial.sellingPrice,
      discountPrice: initial.discountPrice,
      lowStockThreshold: initial.lowStockThreshold,
      isFeatured: initial.isFeatured,
      seoTitle: initial.seoTitle,
      seoDescription: initial.seoDescription,
      socialTitle: initial.socialTitle ?? '',
      socialDescription: initial.socialDescription ?? '',
      socialImage: initial.socialImage ?? '',
      baseCost: initial.baseCost ?? '',
      weightGrams: initial.weightGrams ?? '',
      productLengthMm: initial.productLengthMm ?? '',
      productWidthMm: initial.productWidthMm ?? '',
      productHeightMm: initial.productHeightMm ?? '',
      capacityMl: initial.capacityMl ?? '',
      strapDropMm: initial.strapDropMm ?? '',
      countryOfOrigin: initial.countryOfOrigin ?? '',
      warrantyMonths: initial.warrantyMonths ?? '',
      warrantyDetails: initial.warrantyDetails ?? '',
    },
  });

  const title = form.watch('title');
  const slugValue = form.watch('slug');
  const productType = form.watch('productType');
  const categoryId = form.watch('categoryId');
  const selectedAxes = attributes.filter((attribute) => attributeIds.includes(attribute.id));
  /* Only attributes that support images may offer attribute photos. */
  const imageCapableAxes = selectedAxes.filter((axis) => axis.supportsImages);
  const [slugManuallyEdited, setSlugManuallyEdited] = React.useState(false);
  const previousTitle = React.useRef(initial.title);
  const categoryName = categories.find((category) => category.id === categoryId)?.name ?? null;

  React.useEffect(() => {
    if (previousTitle.current === title) return;
    previousTitle.current = title;
    if (!slugManuallyEdited) {
      form.setValue('slug', slugifyProductTitle(title), { shouldDirty: true, shouldValidate: true });
    }
  }, [form, slugManuallyEdited, title]);

  const setSectionOpen = (id: SectionId, open: boolean) => setOpenSections((previous) => ({ ...previous, [id]: open }));

  /*
   * A duplication draft has no independent per-variant SKU override: variant
   * SKUs always follow the base SKU. Renaming the base SKU therefore renames
   * every variant SKU — the same rule the draft was built with.
   */
  const baseSkuValue = form.watch('baseSku');
  React.useEffect(() => {
    if (!draftEnabled) return;
    setVariants((previous) => {
      if (previous.length === 0) return previous;
      let changed = false;
      const next = previous.map((row) => {
        const sku = duplicateVariantSku(baseSkuValue, row.label || DEFAULT_VARIANT_LABEL);
        if (sku === row.sku) return row;
        changed = true;
        return { ...row, sku };
      });
      return changed ? next : previous;
    });
  }, [baseSkuValue, draftEnabled]);

  /*
   * Serialised forms of the collection state. They are computed during render so
   * the autosave effect can list plain values in its dependency array: a draft
   * is written only when the content actually changed, not on every render.
   */
  const imagesKey = JSON.stringify(images);
  const specificationsKey = JSON.stringify(specifications);
  const tagsKey = JSON.stringify(tags);
  const attributeIdsKey = JSON.stringify(attributeIds);
  const attributeImagesKey = JSON.stringify(attributeImages);
  const attributeValueSelectionKey = JSON.stringify(attributeValueSelection);
  const categoryAttributeValuesKey = JSON.stringify(categoryAttributeValues);
  const variantsKey = JSON.stringify(variants);

  /*
   * Autosave the draft. The suffix and the draft identity are taken from the
   * stored draft and never regenerated here, so reloading, typing or a failed
   * save can never change the slug suffix or the base SKU suffix.
   */
  // Latest draft-state snapshot for the autosave effect below. That effect
  // intentionally triggers on serialized content keys rather than these
  // values' identities (so unrelated re-renders never reset its debounce),
  // and reads the current values from this ref instead.
  const draftStateRef = React.useRef({
    form,
    images,
    specifications,
    tags,
    attributeIds,
    attributePriorities,
    attributeImages,
    attributeValueSelection,
    categoryAttributeValues,
    sizeGuideOverride,
    variants,
  });
  React.useEffect(() => {
    draftStateRef.current = {
      form,
      images,
      specifications,
      tags,
      attributeIds,
      attributePriorities,
      attributeImages,
      attributeValueSelection,
      categoryAttributeValues,
      sizeGuideOverride,
      variants,
    };
  });

  React.useEffect(() => {
    if (!draftEnabled || !draft) return;
    const {
      form,
      images,
      specifications,
      tags,
      attributeIds,
      attributePriorities,
      attributeImages,
      categoryAttributeValues,
      sizeGuideOverride,
      variants,
    } = draftStateRef.current;
    const handle = setTimeout(() => {
      const values = form.getValues();
      const updated: ProductDraft = {
        ...draft,
        updatedAt: new Date().toISOString(),
        status: 'INACTIVE',
        values: {
          title: values.title,
          // The suffix is part of the stored slug; only the editable stem is
          // re-derived when the person edits the slug or the title.
          slug: values.slug.trim() || draft.values.slug,
          baseSku: values.baseSku,
          productType: values.productType,
          categoryId: values.categoryId,
          brandId: values.brandId === 'none' ? '' : values.brandId,
          shortDescription: shortDescriptionText,
          description: draft.values.description,
          descriptionContent: descriptionContent ?? null,
          shortDescriptionContent: shortDescriptionContent ?? null,
          sellingPrice: values.sellingPrice,
          discountPrice: values.discountPrice,
          lowStockThreshold: values.lowStockThreshold,
          isFeatured: values.isFeatured,
          seoTitle: values.seoTitle,
          seoDescription: values.seoDescription,
          socialTitle: values.socialTitle,
          socialDescription: values.socialDescription,
          socialImage: values.socialImage,
          baseCost: values.baseCost,
          weightGrams: values.weightGrams,
          productLengthMm: values.productLengthMm,
          productWidthMm: values.productWidthMm,
          productHeightMm: values.productHeightMm,
          capacityMl: values.capacityMl,
          strapDropMm: values.strapDropMm,
          countryOfOrigin: values.countryOfOrigin,
          warrantyMonths: values.warrantyMonths,
          warrantyDetails: values.warrantyDetails,
        },
        primaryImage,
        images: images.map((image) => ({ url: image.url, alt: image.alt ?? null })),
        specifications,
        tags,
        attributeIds,
        attributePriorities,
        attributeImages,
        attributeValueSelection,
        categoryAttributeValues,
        sizeGuideOverride: sizeGuideOverride ? { title: sizeGuideOverride.title ?? null, notes: sizeGuideOverride.notes ?? null, chart: sizeGuideOverride.chart } : null,
        variants: variants.map((row) => ({
          key: row.key,
          sku: row.sku,
          label: row.label,
          attributeValueIds: row.attributeValueIds,
          sellingPrice: row.sellingPrice,
          discountPrice: row.discountPrice,
          discountDisabled: row.discountDisabled,
          lowStockThreshold: row.lowStockThreshold,
          cost: row.cost,
          imageUrl: row.imageUrl ?? '',
          isActive: row.isActive,
          // Drafts never carry a barcode; the server generates one on create.
          barcode: '' as const,
        })),
      };
      void saveProductDraft(updated).then(() => setDraftSavedAt(updated.updatedAt));
    }, 600);
    return () => clearTimeout(handle);
  }, [
    draftEnabled,
    draft,
    title,
    slugValue,
    baseSkuValue,
    productType,
    categoryId,
    shortDescriptionText,
    descriptionContent,
    shortDescriptionContent,
    primaryImage,
    imagesKey,
    specificationsKey,
    tagsKey,
    attributeIdsKey,
    attributeImagesKey,
    attributeValueSelectionKey,
    categoryAttributeValuesKey,
    variantsKey,
  ]);

  const discardDraft = async () => {
    if (!draftId || !draftUserId) return;
    await deleteProductDraft(draftUserId, draftId);
    toast.success('Draft discarded. Nothing was created.');
    router.push('/products');
  };

  /** Section navigation: open the section, then scroll it into view. */
  const goToSection = (id: SectionId) => {
    setOpenSections((previous) => ({ ...previous, [id]: true }));
    // Wait a frame so a just-expanded section has its full height.
    requestAnimationFrame(() => {
      document.getElementById(`section-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  /** A pasted image URL joins the gallery — the original picker behavior, kept. */
  const addImageUrl = (url: string) => {
    if (images.some((image) => image.url === url)) {
      toast.error('That image is already attached.');
      return;
    }
    if (images.length >= MAX_IMAGES_PER_PRODUCT) {
      toast.error(`You can attach up to ${MAX_IMAGES_PER_PRODUCT} images.`);
      return;
    }
    setImages((previous) => [...previous, { url }]);
  };

  const toggleAxis = (attributeId: string) => {
    setAttributeIds((previous) => (previous.includes(attributeId) ? previous.filter((id) => id !== attributeId) : [...previous, attributeId]));
  };

  /** Restore a hidden variant: same row identity, back into the save payload. */
  const restoreVariant = (key: string) => {
    const row = hiddenVariants.find((entry) => entry.key === key);
    if (!row) return;
    setHiddenVariants((current) => current.filter((entry) => entry.key !== key));
    setVariants((current) => [...current, { ...row, hidden: false, isActive: true }]);
    // The row's values must be part of the persisted selection again.
    setAttributeValueSelection((previous) => {
      const next = { ...previous };
      for (const [attributeId, valueId] of Object.entries(row.attributeValueIds)) {
        next[attributeId] = Array.from(new Set([...(next[attributeId] ?? []), valueId]));
      }
      return next;
    });
    toast.info(`“${row.label || row.sku}” restored — save to apply. Its id, barcode and stock item are unchanged.`);
  };

  const numberOrNull = (value: string) => (value.trim() === '' ? null : Number(value));

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    setVariantError(undefined);
    setBarcodeError(undefined);
    setShortDescriptionError(undefined);
    if (values.productType === 'VARIANT' && selectedAxes.length > 0 && variants.length === 0) {
      setVariantError('Generate variants from your selected options.');
      goToSection('variants');
      return;
    }
    // The existing 400-character short-description limit, applied to the
    // plain-text content of the rich short description. The server enforces
    // the identical rule again.
    if (shortDescriptionContent && shortDescriptionText.length > MAX_SHORT_DESCRIPTION_LENGTH) {
      const message = `Short description must be at most ${MAX_SHORT_DESCRIPTION_LENGTH} characters (currently ${shortDescriptionText.length}).`;
      setShortDescriptionError(message);
      toast.error(message);
      goToSection('descriptions');
      return;
    }
    // Manual barcode pre-flight: a useful field-level error before the server
    // sees anything. Empty always passes — blank means auto-generate (create)
    // or keep-assigned (edit).
    {
      const regularError = manualBarcodeFieldError(values.barcode);
      if (regularError) {
        setBarcodeError(regularError);
        toast.error(regularError);
        goToSection('basic');
        return;
      }
      for (const row of variants) {
        const rowError = manualBarcodeFieldError(row.barcode ?? '');
        if (rowError) {
          setVariantError(`Variant "${row.label || row.sku}": ${rowError}`);
          goToSection('variants');
          return;
        }
      }
    }
    /*
     * Changing an ASSIGNED barcode is sensitive — printed labels and physical
     * stickers may still carry the old code. Collect every replacement (the
     * regular item and each saved variant) and require an explicit
     * confirmation showing old -> new before the save proceeds. Unchanged or
     * empty fields never trigger it, and the server re-validates everything.
     */
    const replacements: Array<{ label: string; from: string; to: string }> = [];
    const regularBarcode = values.barcode.trim();
    if (isEdit && initial.barcode && regularBarcode && regularBarcode !== initial.barcode) {
      replacements.push({ label: 'Product barcode', from: initial.barcode, to: regularBarcode });
    }
    for (const row of variants) {
      const original = initial.variants.find((entry) => entry.id === row.id)?.barcode ?? null;
      const current = row.barcode?.trim() ?? '';
      if (row.id && original && current && current !== original) {
        replacements.push({ label: row.label || row.sku, from: original, to: current });
      }
    }
    if (replacements.length > 0) {
      setBarcodeChange(replacements);
      return;
    }
    await doSubmit(values);
  });

  /** The actual save, run directly or after the barcode-change confirmation. */
  const doSubmit = async (values: FormValues) => {
    const variantPayload =
      values.productType === 'VARIANT'
        ? variants.length > 0
          ? variants.map((row) => ({
              // A draft variant has no `id` (its `key` is client-side only), so
              // the server always creates a new variant — never re-attaching
              // an existing one.
              id: row.id,
              sku: row.sku,
              label: row.label,
              attributeValueIds: row.attributeValueIds,
              /*
               * Manual barcode, kept a string. Empty/undefined means
               * "generate" for new rows and "keep the assigned barcode" for
               * saved rows — clearing a field never erases a barcode.
               */
              barcode: row.barcode?.trim() || undefined,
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
      // A duplicated product is created inactive; ordinary creation omits it.
      ...(!isEdit && initial.status === 'INACTIVE' ? { status: 'INACTIVE' as const } : {}),
      title: values.title,
      slug: values.slug.trim() || null,
      baseSku: values.baseSku,
      productType: values.productType,
      categoryId: values.categoryId,
      brandId: values.brandId === 'none' ? null : values.brandId,
      sellingPrice: values.sellingPrice,
      discountPrice: values.discountPrice || null,
      lowStockThreshold: values.lowStockThreshold ? Number(values.lowStockThreshold) : null,
      isFeatured: values.isFeatured,
      /*
       * Explicit primary image (null = the product has none). The server rule
       * (domain/media.ts) guarantees the primary is part of the gallery and
       * never silently picks one — this form never did anymore either.
       */
      primaryImage,
      images: images.map((image) => ({ url: image.url, alt: image.alt ?? null })),
      /*
       * Rich descriptions: only the structured documents are sent; the server
       * renders and sanitizes the stored HTML and derives the plain-text
       * projections used by cards, search and public-API consumers. The legacy
       * plain-text `description`/`shortDescription` fields are intentionally
       * NOT sent — an update leaves existing text untouched unless rich
       * content replaces it.
       */
      descriptionContent: descriptionContent ?? null,
      shortDescriptionContent: shortDescriptionContent ?? null,
      seoTitle: values.seoTitle || null,
      seoDescription: values.seoDescription || null,
      socialTitle: values.socialTitle || null,
      socialDescription: values.socialDescription || null,
      socialImage: values.socialImage.trim() || null,
      /* Only sent when the caller may edit costs; the server enforces it too. */
      ...(initial.canEditCost ? { baseCost: values.baseCost.trim() || null } : {}),
      // Customer-facing details (informational; no tax/policy implied).
      weightGrams: numberOrNull(values.weightGrams),
      productLengthMm: numberOrNull(values.productLengthMm),
      productWidthMm: numberOrNull(values.productWidthMm),
      productHeightMm: numberOrNull(values.productHeightMm),
      capacityMl: numberOrNull(values.capacityMl),
      strapDropMm: numberOrNull(values.strapDropMm),
      countryOfOrigin: values.countryOfOrigin.trim() || null,
      warrantyMonths: numberOrNull(values.warrantyMonths),
      warrantyDetails: values.warrantyDetails.trim() || null,
      // Category-scoped product attributes and the size-guide override.
      categoryAttributes: Object.entries(categoryAttributeValues).map(([categoryAttributeId, value]) => ({
        categoryAttributeId,
        value: value.trim() || null,
      })),
      sizeGuideOverride: sizeGuideOverride
        ? { title: sizeGuideOverride.title ?? null, notes: sizeGuideOverride.notes ?? null, chart: sizeGuideOverride.chart }
        : null,
      specifications,
      tags: tags.map((label) => ({ label })),
      attributePriorities: attributeIds
        .filter((attributeId) => attributePriorities[attributeId] !== undefined)
        .map((attributeId) => ({ attributeId, imagePriority: attributePriorities[attributeId] })),
      // The REGULAR product's manual barcode; empty means auto/keep. Variant
      // products carry their barcodes per row instead.
      ...(values.productType === 'REGULAR' && values.barcode.trim() ? { barcode: values.barcode.trim() } : {}),
      // The persisted per-attribute selection subset (generation inputs).
      ...(values.productType === 'VARIANT' && attributeIds.length > 0
        ? {
            attributeSelections: attributeIds.map((attributeId) => ({
              attributeId,
              valueIds: attributeValueSelection[attributeId] ?? [],
            })),
          }
        : {}),
      attributeIds,
      /*
       * Attribute photos are sent ONLY for attributes that support images —
       * the ones the selector actually shows. A flat list including cleared
       * values (sent as null) so the server can tell "remove this photo"
       * apart from "said nothing". Inheritance rules are unchanged.
       */
      attributeImages: imageCapableAxes.flatMap((axis) =>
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
      /*
       * The draft is removed only now, after the product exists. A failed save
       * falls through below and leaves the draft exactly as it was.
       */
      if (draftEnabled && draftId && draftUserId) {
        await deleteProductDraft(draftUserId, draftId);
      }
      toast.success(isEdit ? 'Product updated.' : draftEnabled ? 'Product created from draft. The draft was removed.' : 'Product created.');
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
        } else if (field === 'variants' || field === 'attributeSelections') {
          setVariantError(messages[0]);
          goToSection('variants');
        } else if (field === 'barcode') {
          setBarcodeError(messages[0]);
          goToSection('basic');
        } else if (field === 'shortDescriptionContent' || field === 'shortDescription') {
          setShortDescriptionError(messages[0]);
          goToSection('descriptions');
        } else if (field === 'descriptionContent' || field === 'description') {
          goToSection('descriptions');
        }
      }
      // Server-rejected fields get the same treatment as client validation:
      // message under the input, cursor in the first one.
      applyServerFieldErrors(form, formFields);
      if (Object.keys(formFields).length > 0) toast.error(formFields[Object.keys(formFields)[0]][0]);
    }
  };

  const errorEntries = Object.entries(form.formState.errors).filter(([field]) => field !== 'variants');
  const FIELD_LABELS: Record<string, string> = {
    title: 'Title', slug: 'Slug', baseSku: 'Base SKU', categoryId: 'Category', sellingPrice: 'Selling price',
    discountPrice: 'Discount price', lowStockThreshold: 'Low stock threshold',
    seoTitle: 'SEO title', seoDescription: 'SEO description',
    shortDescription: 'Short description', baseCost: 'Current cost', weightGrams: 'Product weight (g)',
    socialTitle: 'Social title', socialDescription: 'Social description', socialImage: 'Social image',
    countryOfOrigin: 'Country of origin', warrantyMonths: 'Warranty (months)', warrantyDetails: 'Warranty details',
    productLengthMm: 'Product length', productWidthMm: 'Product width', productHeightMm: 'Product height',
    capacityMl: 'Capacity', strapDropMm: 'Strap drop / handle height',
  };



  const sectionProps = (id: SectionId) => ({
    id: `section-${id}`,
    title: `${SECTIONS.find((section) => section.id === id)!.number} · ${SECTIONS.find((section) => section.id === id)!.title}`,
    description: SECTIONS.find((section) => section.id === id)!.description,
    open: openSections[id],
    onOpenChange: (open: boolean) => setSectionOpen(id, open),
  });

  return (
    <form onSubmit={onSubmit} className={`mx-auto max-w-5xl space-y-5 ${FORM_ACTION_BAR_SPACE_ALWAYS}`} noValidate>
      {serverError ? <FormBanner title="Could not save product" description={serverError} /> : null}
      {/*
        Confirmation for changing ASSIGNED barcodes. Shown only when a saved
        barcode is actually being replaced; lists every old -> new pair. The
        server re-validates the replacement (format, check digit, uniqueness)
        regardless of this dialog.
      */}
      <AlertDialog open={barcodeChange !== null} onOpenChange={(open) => { if (!open) setBarcodeChange(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Change barcode?</AlertDialogTitle>
            <AlertDialogDescription>
              You are about to change an assigned barcode. Previously printed labels and physical
              barcode stickers may still show the old code — scanners will no longer find the item
              by it. The old value stops working immediately on save.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ul className="space-y-1.5 rounded-md border p-2.5 text-sm">
            {barcodeChange?.map((replacement) => (
              <li key={`${replacement.from}->${replacement.to}`} className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 truncate font-medium">{replacement.label}</span>
                <span className="font-mono text-xs tabular-nums text-muted-foreground line-through">{replacement.from}</span>
                <span aria-hidden className="text-xs text-muted-foreground">→</span>
                <span className="font-mono text-xs tabular-nums text-foreground">{replacement.to}</span>
              </li>
            ))}
          </ul>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep old barcode</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => {
                event.preventDefault();
                setBarcodeChange(null);
                void form.handleSubmit(async (values) => {
                  await doSubmit(values);
                })();
              }}
            >
              Change barcode and save
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {draftEnabled && draft ? (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-sky-500/30 bg-sky-500/5 p-3">
          <div className="min-w-0">
            <p className="text-sm font-medium">Duplicating “{draft.sourceProductTitle}”</p>
            <p className="mt-1 text-xs text-muted-foreground">
              This is a draft stored in this browser only — no product exists yet. It will be created inactive, with fresh barcodes,
              when you save. If saving fails the draft is kept.
              {draftSavedAt ? ` Draft autosaved ${new Date(draftSavedAt).toLocaleTimeString()}.` : ''}
            </p>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => void discardDraft()}>
            <Trash2 className="size-4" /> Discard draft
          </Button>
        </div>
      ) : null}
      <FormErrorSummary
        count={errorEntries.length + (variantError ? 1 : 0) + (shortDescriptionError ? 1 : 0)}
        fields={[
          ...errorEntries.map(([field]) => ({ name: field, label: FIELD_LABELS[field] ?? field })),
          ...(shortDescriptionError ? [{ name: 'shortDescriptionContent', label: 'Short description' }] : []),
        ]}
        onFieldClick={focusField}
      />
      {variantError && errorEntries.length === 0 ? (
        <FormBanner tone="error" title="Variants need attention" description={variantError} />
      ) : null}

      <div className="lg:grid lg:grid-cols-[220px_1fr] lg:items-start lg:gap-6">
        {/* Sticky desktop section navigation — hidden on phones, where a
            cramped sidebar would steal the width the fields need. */}
        <nav aria-label="Product form sections" className="hidden lg:sticky lg:top-24 lg:block">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Sections</p>
          <ol className="space-y-1">
            {SECTIONS.map((section) => (
              <li key={section.id}>
                <button
                  type="button"
                  onClick={() => goToSection(section.id)}
                  className={cn(
                    'flex w-full items-baseline gap-2 rounded-md px-2 py-1.5 text-left text-sm transition-colors hover:bg-accent',
                    openSections[section.id] ? 'font-medium text-foreground' : 'text-muted-foreground',
                  )}
                  aria-current={openSections[section.id] ? undefined : false}
                >
                  <span className="text-xs tabular-nums text-muted-foreground">{section.number}.</span>
                  <span className="min-w-0">{section.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </nav>

        <div className="min-w-0 space-y-5">
          {/* 1 — Basic information */}
          <FormSection {...sectionProps('basic')}>
            <FieldRow className="gap-4">
              <FormField id="title" label="Title" required error={form.formState.errors.title?.message} className="col-span-full">
                <Input id="title" {...form.register('title')} />
              </FormField>
              <FormField
                id="slug"
                label="Slug"
                error={form.formState.errors.slug?.message}
                className="col-span-full"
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
              {productType === 'REGULAR' ? (
                <FormField
                  id="barcode"
                  label="Barcode (EAN-13)"
                  error={barcodeError ?? form.formState.errors.barcode?.message}
                  className="col-span-full sm:col-span-1"
                  hint={
                    isEdit && initial.barcode
                      ? 'Assigned — leave unchanged to keep it, or replace it (a confirmation will ask before saving).'
                      : 'Optional. Leave blank and one is generated automatically when you save.'
                  }
                >
                  <Input
                    id="barcode"
                    inputMode="numeric"
                    className="font-mono tabular-nums"
                    placeholder="13 digits"
                    value={form.watch('barcode')}
                    onChange={(event) => {
                      // Digits only, capped at 13 — the value stays a string.
                      const digits = event.target.value.replace(/\D/g, '').slice(0, 13);
                      form.setValue('barcode', digits, { shouldDirty: true, shouldValidate: true });
                    }}
                  />
                </FormField>
              ) : null}
              <FormField id="categoryId" label="Category" required error={form.formState.errors.categoryId?.message}>
                <Select value={categoryId} onValueChange={(value) => form.setValue('categoryId', value, { shouldValidate: true })}>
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
              <div className="flex items-center justify-between gap-3 rounded-lg border p-3 col-span-full">
                <div>
                  <p className="text-sm font-medium">Featured product</p>
                  <p className="text-xs text-muted-foreground">Highlighted on reports and pickers.</p>
                </div>
                <label className="flex size-11 shrink-0 cursor-pointer items-center justify-center">
                  <Switch checked={form.watch('isFeatured')} onCheckedChange={(checked) => form.setValue('isFeatured', checked)} aria-label="Featured product" />
                </label>
              </div>
            </FieldRow>
          </FormSection>

          {/* 2 — Primary image and gallery */}
          <FormSection {...sectionProps('media')}>
            <ProductMediaManager
              primaryImage={primaryImage}
              images={images}
              onChange={(next) => {
                setPrimaryImage(next.primaryImage);
                setImages(next.images);
              }}
              onAddUrl={addImageUrl}
            />
          </FormSection>

          {/* 3 — Short and long descriptions */}
          <FormSection {...sectionProps('descriptions')}>
            <FormField
              id="shortDescription"
              label="Short description"
              error={shortDescriptionError}
              hint={`Formatted summary shown on the product page; cards and search results use its plain text. Up to ${MAX_SHORT_DESCRIPTION_LENGTH} characters of text.`}
            >
              <RichTextEditor
                value={shortDescriptionContent as Record<string, unknown> | null}
                onChange={(doc) => {
                  setShortDescriptionContent(doc);
                  setShortDescriptionError(undefined);
                }}
                legacyDescription={initial.shortDescription || undefined}
                textLimit={MAX_SHORT_DESCRIPTION_LENGTH}
                onTextChange={setShortDescriptionText}
                ariaLabel="Short product description"
                placeholder="One or two lines that sum the product up… Type “/” for formatting and images."
                compact
              />
            </FormField>
            <FormField
              id="description"
              label="Long description"
              description="Headings, lists, links, quotes and images — type “/” to insert blocks, paste or drop images to upload them. The formatted content is stored as structured data and rendered safely on the storefront."
            >
              <RichTextEditor value={descriptionContent as Record<string, unknown> | null} onChange={setDescriptionContent} legacyDescription={initial.description || undefined} />
            </FormField>
          </FormSection>

          {/* 4 — Variants and options (with the stock alert) */}
          <FormSection {...sectionProps('variants')}>
            {productType === 'VARIANT' ? (
              <>
                <div className="space-y-2">
                  <p className="text-sm font-medium">Attributes used for this product</p>
                  <p className="text-xs text-muted-foreground">These define what customers pick when buying — they are separate from the informational product attributes in section 6.</p>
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
                  /* Lets each row preview the photo it would inherit (variant -> attribute -> product). */
                  attributeImages={attributeImages}
                  productImage={primaryImage ?? images[0]?.url ?? null}
                  initialRows={variants}
                  hiddenRows={hiddenVariants}
                  initialSelection={Object.keys(initial.attributeValueSelection ?? {}).length > 0 ? initial.attributeValueSelection : undefined}
                  onSelectionChange={setAttributeValueSelection}
                  onRestoreHidden={(row) => setHiddenVariants((current) => current.filter((entry) => entry.key !== row.key))}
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
                {/* Attribute images: ONLY attributes that support images appear,
                    and the whole block disappears when none of the selected
                    attributes does. Inheritance rules are unchanged. */}
                {imageCapableAxes.length > 0 ? (
                  <div className="space-y-3 border-t pt-4">
                    <div>
                      <p className="text-sm font-medium">Attribute images</p>
                      <p className="text-xs text-muted-foreground">
                        Product-specific photos assigned to each value of the image-capable attributes. A variant photo wins, then its attribute photo, then
                        the product image — unchanged inheritance rules.
                      </p>
                    </div>
                    {imageCapableAxes.map((axis) => (
                      <div key={axis.id} className="space-y-2">
                        <p className="text-xs font-medium text-muted-foreground">{axis.name}</p>
                        <FieldRow className="gap-2">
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
                        </FieldRow>
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-sm text-muted-foreground">
                This is a regular product — it is sold as a single item with SKU <span className="font-mono">{form.watch('baseSku') || '—'}</span>. Switch the
                product type in section 1 (before the first save) to sell it in options.
              </p>
            )}

            {/* Stock alert — the product's default low-stock threshold. The
                default + per-variant override behaviour is unchanged: a
                variant's own threshold wins, then this default, then no
                warning at all. */}
            <div className="space-y-3 rounded-lg border p-3" data-testid="stock-alert">
              <div>
                <p className="text-sm font-medium">Stock alert</p>
                <p className="text-xs text-muted-foreground">
                  {productType === 'VARIANT'
                    ? 'The default low-stock threshold for this product. A variant can override it with its own threshold; clearing an override restores this default. Leave empty for no warning.'
                    : 'The low-stock threshold for this product’s single stock item. Leave empty for no warning.'}
                </p>
              </div>
              <FormField id="lowStockThreshold" label="Default low-stock threshold" description="Warn when available stock is at or below this many units.">
                <Input id="lowStockThreshold" inputMode="numeric" className="text-right tabular-nums sm:max-w-40" placeholder="No warning" {...form.register('lowStockThreshold')} />
              </FormField>
            </div>
          </FormSection>

          {/* 5 — Pricing */}
          <FormSection {...sectionProps('pricing')}>
            <FieldRow className="gap-4">
              <FormField id="sellingPrice" label="Selling price (৳)" required error={form.formState.errors.sellingPrice?.message}>
                <Input id="sellingPrice" inputMode="decimal" className="text-right tabular-nums" {...form.register('sellingPrice')} />
              </FormField>
              <FormField
                id="discountPrice"
                label="Discount price (৳)"
                description="Optional. Must be lower than the selling price."
                error={form.formState.errors.discountPrice?.message}
              >
                <Input id="discountPrice" inputMode="decimal" className="text-right tabular-nums" {...form.register('discountPrice')} />
              </FormField>
              {initial.canEditCost ? (
                <div className="col-span-full">
                  <AdvancedBlock title="Cost" description="Internal only — never shown on the storefront.">
                    <FormField
                      id="baseCost"
                      label={productType === 'REGULAR' ? 'Current cost (৳)' : 'Default cost (৳)'}
                      description={
                        productType === 'REGULAR'
                          ? 'The one authoritative cost of this product. Receipts and orders keep their own snapshots.'
                          : 'Optional starting cost for the Default variant. Variant costs are set in the variant grid.'
                      }
                    >
                      <Input id="baseCost" inputMode="decimal" className="text-right tabular-nums" {...form.register('baseCost')} />
                    </FormField>
                    <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground">
                      Changing a cost writes no stock movement and never re-prices past orders or purchase receipts.
                    </p>
                  </AdvancedBlock>
                </div>
              ) : (
                <p className="rounded-md bg-muted/50 p-2 text-xs text-muted-foreground col-span-full">Cost fields are hidden for your role.</p>
              )}
            </FieldRow>
          </FormSection>

          {/* 6 — Product attributes, specifications and size guide */}
          <FormSection {...sectionProps('attributes')}>
            <CategoryAttributesAndSizeGuide
              categoryId={categoryId}
              categoryName={categoryName}
              values={categoryAttributeValues}
              onValuesChange={setCategoryAttributeValues}
              sizeGuideOverride={sizeGuideOverride}
              onSizeGuideOverrideChange={setSizeGuideOverride}
              canManageAttributes={Boolean(initial.canManageAttributes)}
              canManageSizeGuide={Boolean(initial.canManageSizeGuide)}
            />

            <div className="space-y-2 border-t pt-4">
              <p className="text-sm font-medium">Specifications</p>
              <p className="text-xs text-muted-foreground">Free-form label/value facts shown on the product page. Not filterable — use category attributes above for filterable data.</p>
              {specifications.length === 0 ? <p className="text-xs text-muted-foreground">No specifications yet.</p> : null}
              {specifications.map((specification, index) => (
                <div key={index} className="flex flex-col gap-2 sm:flex-row">
                  <Input
                    value={specification.label}
                    onChange={(event) =>
                      setSpecifications((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, label: event.target.value } : row)))
                    }
                    placeholder="Label (e.g. Care instructions)"
                    aria-label={`Specification ${index + 1} label`}
                    maxLength={80}
                  />
                  <Input
                    value={specification.value}
                    onChange={(event) =>
                      setSpecifications((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, value: event.target.value } : row)))
                    }
                    placeholder="Value (e.g. Wipe with a dry cloth)"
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

            <div className="space-y-2 border-t pt-4">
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

            <AdvancedBlock
              title="Additional information"
              description="Product weight, customer-facing dimensions, country of origin and warranty — all optional."
              defaultOpen={Boolean(
                initial.weightGrams || initial.productLengthMm || initial.productWidthMm || initial.productHeightMm || initial.capacityMl || initial.strapDropMm || initial.countryOfOrigin || initial.warrantyMonths || initial.warrantyDetails,
              )}
            >
              <FormField
                id="weightGrams"
                label="Product weight (g)"
                description="The actual weight of the product itself. Informational — not a shipping or parcel weight."
              >
                <Input id="weightGrams" inputMode="numeric" className="text-right tabular-nums sm:max-w-40" {...form.register('weightGrams')} />
              </FormField>
              <p className="text-xs font-medium text-muted-foreground">Product dimensions — what the customer sees</p>
              <div className="grid grid-cols-3 gap-2">
                <FormField id="productLengthMm" label="Length (mm)">
                  <Input id="productLengthMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('productLengthMm')} />
                </FormField>
                <FormField id="productWidthMm" label="Width (mm)">
                  <Input id="productWidthMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('productWidthMm')} />
                </FormField>
                <FormField id="productHeightMm" label="Height (mm)">
                  <Input id="productHeightMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('productHeightMm')} />
                </FormField>
              </div>
              <FieldRow className="gap-4">
                <FormField id="capacityMl" label="Capacity (ml)" description="e.g. bag capacity. Leave empty when it does not apply.">
                  <Input id="capacityMl" inputMode="numeric" className="text-right tabular-nums" {...form.register('capacityMl')} />
                </FormField>
                <FormField id="strapDropMm" label="Strap drop / handle height (mm)" description="e.g. bag strap drop. Leave empty when it does not apply.">
                  <Input id="strapDropMm" inputMode="numeric" className="text-right tabular-nums" {...form.register('strapDropMm')} />
                </FormField>
                <FormField id="countryOfOrigin" label="Country of origin" description="Where this product was made — distinct from the brand's country and the supplier.">
                  <Input id="countryOfOrigin" maxLength={80} placeholder="e.g. Bangladesh" {...form.register('countryOfOrigin')} />
                </FormField>
                <FormField id="warrantyMonths" label="Warranty (months)" description="Optional. Leave empty when no warranty applies.">
                  <Input id="warrantyMonths" inputMode="numeric" className="text-right tabular-nums" {...form.register('warrantyMonths')} />
                </FormField>
                <FormField id="warrantyDetails" label="Warranty details" className="col-span-full" description="What the warranty covers, in plain words.">
                  <Textarea id="warrantyDetails" rows={2} maxLength={500} {...form.register('warrantyDetails')} />
                </FormField>
              </FieldRow>
            </AdvancedBlock>
          </FormSection>

          {/* 7 — SEO and social metadata with a live search + social preview */}
          <FormSection {...sectionProps('seo')}>
            <FieldRow className="gap-4">
              <FormField id="seoTitle" label="SEO title">
                <Input id="seoTitle" {...form.register('seoTitle')} />
              </FormField>
              <FormField id="socialTitle" label="Social title">
                <Input id="socialTitle" maxLength={200} {...form.register('socialTitle')} />
              </FormField>
              <FormField id="seoDescription" label="SEO description">
                <Textarea id="seoDescription" rows={3} {...form.register('seoDescription')} />
              </FormField>
              <FormField id="socialDescription" label="Social description">
                <Textarea id="socialDescription" rows={3} maxLength={400} {...form.register('socialDescription')} />
              </FormField>
              <FormField id="socialImage" label="Social image URL" className="col-span-full">
                <Input id="socialImage" className="font-mono text-xs" {...form.register('socialImage')} />
              </FormField>
            </FieldRow>
            <div className="border-t pt-4">
              <SeoPreview
                title={title}
                slug={slugValue || slugifyProductTitle(title)}
                seoTitle={form.watch('seoTitle')}
                seoDescription={form.watch('seoDescription')}
                shortDescription={shortDescriptionText.trim() ? shortDescriptionText : (initial.shortDescription ?? '')}
                socialTitle={form.watch('socialTitle')}
                socialDescription={form.watch('socialDescription')}
                socialImage={form.watch('socialImage')}
                primaryImage={primaryImage ?? images[0]?.url ?? null}
              />
            </div>
          </FormSection>
        </div>
      </div>

      {/*
        One action bar, pinned to the bottom at every width.

        This form is long enough that its submit button used to exist twice: a
        plain pair at the very end on desktop, and a separate phone-only strip.
        The desktop copy sat below every section, so saving meant scrolling the
        whole page. There is now a single bar that stays reachable throughout the
        form on desktop and on mobile, with the loading and disabled states the
        form already computed, and the form reserves matching bottom padding so
        the bar never covers the last control or its validation message.
      */}
      <MobileFormActions showOnDesktop>
        <Button type="button" variant="outline" onClick={() => router.back()} className="shrink-0">
          Cancel
        </Button>
        <Button type="submit" loading={pending} disabled={!canSubmit} className="min-w-0 flex-1 sm:flex-none">
          <Save className="size-4" /> {isEdit ? 'Save changes' : 'Create product'}
        </Button>
      </MobileFormActions>
    </form>
  );
}
