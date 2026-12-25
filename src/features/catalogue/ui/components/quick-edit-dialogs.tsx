'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Pencil, Tag, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Checkbox } from '@/components/ui/checkbox';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import {
  setAttributeImagePriorityAction,
  updateProductClassificationAction,
  updateProductPricingAction,
  updateProductStockPolicyAction,
  updateVariantBulkAction,
  updateVariantPricingAction,
} from '@/features/catalogue/server/actions';
import { formatMoney } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

/**
 * Focused editors for the product detail page.
 *
 * Each dialog posts only the fields it owns through its own command — a price
 * change can never overwrite an attribute image, and an old form payload cannot
 * undo a quick edit because every command bumps the product version. Errors come
 * back from the server (validation, permissions, version conflict) and are shown
 * as-is rather than being guessed at on the client.
 */

type Variant = {
  id: string;
  label: string;
  sku: string;
  sellingPrice: string | null;
  discountPrice: string | null;
  discountDisabled: boolean;
  effectiveSelling: string;
  effectiveDiscount: string | null;
};

type Message = { ok: true } | { ok: false; error: string; fieldErrors?: Record<string, string[]> };
const messageOf = (result: Message) => (result.ok ? null : Object.values(result.fieldErrors ?? {}).flat()[0] ?? result.error);

function useRun(onDone: () => void) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const run = (task: () => Promise<Message>) => {
    startTransition(async () => {
      const result = await task();
      const problem = messageOf(result);
      if (problem) toast.error(problem);
      else {
        toast.success('Saved.');
        onDone();
        router.refresh();
      }
    });
  };
  return { pending, run };
}

/** Base price and discount of the product itself. Variants inherit unless they override. */
export function ProductPricingDialog({
  productId,
  sellingPrice,
  discountPrice,
  variantCount,
  trigger,
}: {
  productId: string;
  sellingPrice: string;
  discountPrice: string | null;
  variantCount: number;
  /**
   * Render the opener as something other than the default outlined button.
   * The product detail page opens this dialog from a row in the header's
   * three-dot menu, so it supplies a `DropdownMenuItem`; everything else keeps
   * the button it already had.
   */
  trigger?: (openDialog: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [selling, setSelling] = React.useState(sellingPrice);
  const [discount, setDiscount] = React.useState(discountPrice ?? '');
  const [reason, setReason] = React.useState('');
  const { pending, run } = useRun(() => setOpen(false));

  React.useEffect(() => {
    if (open) {
      setSelling(sellingPrice);
      setDiscount(discountPrice ?? '');
      setReason('');
    }
  }, [open, sellingPrice, discountPrice]);

  return (
    <>
      {trigger ? (
        trigger(() => setOpen(true))
      ) : (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Pencil className="size-3.5" /> Edit base price
        </Button>
      )}
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Base price"
        description={
          variantCount > 0
            ? 'Variants that do not override a price inherit this immediately. Manual variant prices and “no discount” choices are kept.'
            : 'This product has one sellable item, so this is the price it sells at.'
        }
        mobileDefaultHeight={0.62}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              disabled={!selling.trim()}
              onClick={() =>
                run(() => updateProductPricingAction({ productId, sellingPrice: selling.trim(), discountPrice: discount.trim() || null, reason: reason.trim() || undefined }))
              }
            >
              Save price
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="base-selling" className="text-xs">
              Selling price (৳)
            </Label>
            <Input id="base-selling" inputMode="decimal" value={selling} onChange={(event) => setSelling(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="base-discount" className="text-xs">
              Discount price (৳) — leave empty for no discount
            </Label>
            <Input id="base-discount" inputMode="decimal" value={discount} onChange={(event) => setDiscount(event.target.value)} placeholder="None" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="base-reason" className="text-xs">
              Note (optional)
            </Label>
            <Input id="base-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} placeholder="Why is the price changing?" />
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}

/** One variant's own price, or the explicit decision to inherit again. */
export function VariantPricingDialog({ productId, variant, trigger }: { productId: string; variant: Variant; trigger?: React.ReactNode }) {
  const [open, setOpen] = React.useState(false);
  const [selling, setSelling] = React.useState(variant.sellingPrice ?? '');
  const [discount, setDiscount] = React.useState(variant.discountPrice ?? '');
  const [disabled, setDisabled] = React.useState(variant.discountDisabled);
  const [reason, setReason] = React.useState('');
  const { pending, run } = useRun(() => setOpen(false));

  return (
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        {trigger ?? <><Tag className="size-3.5" /> Price</>}
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title={`Price — ${variant.label}`}
        description={`Currently sells at ${formatMoney(variant.effectiveSelling)}${variant.effectiveDiscount ? ` (was ${formatMoney(variant.effectiveSelling)}, now ${formatMoney(variant.effectiveDiscount)})` : ''}. Empty fields inherit the product price.`}
        mobileDefaultHeight={0.7}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              onClick={() =>
                run(() =>
                  updateVariantPricingAction({
                    productId,
                    variantId: variant.id,
                    sellingPrice: selling.trim() || null,
                    discountPrice: disabled ? null : discount.trim() || null,
                    discountDisabled: disabled,
                    reason: reason.trim() || undefined,
                  }),
                )
              }
            >
              Save variant price
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor={`variant-selling-${variant.id}`} className="text-xs">
              Selling price (৳) — empty inherits
            </Label>
            <Input id={`variant-selling-${variant.id}`} inputMode="decimal" value={selling} onChange={(event) => setSelling(event.target.value)} placeholder="Inherit" />
          </div>
          <div className="flex items-center justify-between gap-2 rounded-lg border p-2.5">
            <div>
              <p className="text-xs font-medium">Do not apply the product discount</p>
              <p className="text-xs text-muted-foreground">Use this when this variant should never be discounted.</p>
            </div>
            <Switch checked={disabled} onCheckedChange={setDisabled} aria-label="Disable inherited discount" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`variant-discount-${variant.id}`} className="text-xs">
              Variant discount price (৳)
            </Label>
            <Input
              id={`variant-discount-${variant.id}`}
              inputMode="decimal"
              value={disabled ? '' : discount}
              disabled={disabled}
              onChange={(event) => setDiscount(event.target.value)}
              placeholder={disabled ? 'Disabled' : 'Inherit'}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`variant-reason-${variant.id}`} className="text-xs">
              Note (optional)
            </Label>
            <Input id={`variant-reason-${variant.id}`} value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}

/** Applies one field to the variants the user ticked — never a guessed “all”. */
export function BulkVariantDialog({
  productId,
  variants,
  selectedIds,
}: {
  productId: string;
  variants: Variant[];
  selectedIds: string[];
}) {
  const [open, setOpen] = React.useState(false);
  const [field, setField] = React.useState<'sellingPrice' | 'discountPrice' | 'cost'>('sellingPrice');
  const [value, setValue] = React.useState('');
  const [disableDiscount, setDisableDiscount] = React.useState(false);
  const [reason, setReason] = React.useState('');
  const { pending, run } = useRun(() => setOpen(false));
  const selected = variants.filter((variant) => selectedIds.includes(variant.id));

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)} disabled={selected.length === 0}>
        <Tag className="size-3.5" /> Bulk update ({selected.length})
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title={`Bulk update ${selected.length} variant(s)`}
        description="Only the fields you fill in change. Variants you did not select are untouched."
        mobileDefaultHeight={0.72}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              onClick={() =>
                run(() =>
                  updateVariantBulkAction({
                    productId,
                    variantIds: selectedIds,
                    ...(field === 'sellingPrice' ? { sellingPrice: value.trim() || null } : {}),
                    ...(field === 'discountPrice' ? { discountPrice: value.trim() || null } : {}),
                    ...(field === 'cost' ? { cost: value.trim() || null } : {}),
                    ...(field === 'discountPrice' && disableDiscount ? { discountDisabled: true } : {}),
                    reason: reason.trim() || undefined,
                  }),
                )
              }
            >
              Apply to {selected.length}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="max-h-28 space-y-1 overflow-y-auto rounded-lg border p-2 text-xs text-muted-foreground">
            {selected.map((variant) => (
              <p key={variant.id}>
                {variant.label} · {variant.sku}
              </p>
            ))}
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Field</Label>
            <Select value={field} onValueChange={(next) => setField(next as typeof field)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sellingPrice">Selling price override</SelectItem>
                <SelectItem value="discountPrice">Discount price override</SelectItem>
                <SelectItem value="cost">Current unit cost</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="bulk-value" className="text-xs">
              {field === 'cost' ? 'Current cost (৳)' : 'Amount (৳) — empty clears the override'}
            </Label>
            <Input id="bulk-value" inputMode="decimal" value={value} onChange={(event) => setValue(event.target.value)} />
          </div>
          {field === 'discountPrice' ? (
            <div className="flex items-center gap-2">
              <Checkbox id="bulk-disable" checked={disableDiscount} onCheckedChange={(checked) => setDisableDiscount(checked === true)} />
              <Label htmlFor="bulk-disable" className="text-xs">
                Also stop applying the product discount to these variants
              </Label>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="bulk-reason" className="text-xs">
              Reason (optional, logged for cost changes)
            </Label>
            <Input id="bulk-reason" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} />
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}

/** Category, brand, featured flag and tags — no prices involved. */
export function ClassificationDialog({
  productId,
  categoryId,
  brandId,
  isFeatured,
  categories,
  brands,
  trigger,
}: {
  productId: string;
  categoryId: string;
  brandId: string | null;
  isFeatured: boolean;
  categories: Array<{ id: string; name: string }>;
  brands: Array<{ id: string; name: string }>;
  /** See `ProductPricingDialog`'s `trigger`: opens the dialog from a menu row. */
  trigger?: (openDialog: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [category, setCategory] = React.useState(categoryId);
  const [brand, setBrand] = React.useState(brandId ?? 'none');
  const [featured, setFeatured] = React.useState(isFeatured);
  const { pending, run } = useRun(() => setOpen(false));

  return (
    <>
      {trigger ? (
        trigger(() => setOpen(true))
      ) : (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Pencil className="size-3.5" /> Classification
        </Button>
      )}
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Category and brand"
        description="Hiding a category or brand in Catalogue Settings does not move existing products."
        mobileDefaultHeight={0.68}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              onClick={() =>
                run(() =>
                  updateProductClassificationAction({
                    productId,
                    categoryId: category,
                    brandId: brand === 'none' ? null : brand,
                    isFeatured: featured,
                  }),
                )
              }
            >
              Save
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label className="text-xs">Category</Label>
            <Select value={category} onValueChange={setCategory}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {categories.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label className="text-xs">Brand</Label>
            <Select value={brand} onValueChange={setBrand}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">No brand</SelectItem>
                {brands.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-2 rounded-lg border p-2.5">
            <div>
              <p className="text-xs font-medium">Featured</p>
              <p className="text-xs text-muted-foreground">Storefronts may highlight featured products.</p>
            </div>
            <Switch checked={featured} onCheckedChange={setFeatured} aria-label="Featured" />
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}

/**
 * Stock alert: the product's default low-stock threshold. Per-variant
 * overrides keep working exactly as before (a variant's own threshold wins,
 * then this default, then no warning). Product-level replenishment/shipping
 * facts were removed from the product — stock management itself is unchanged.
 */
export function StockPolicyDialog({
  productId,
  lowStockThreshold,
  trigger,
}: {
  productId: string;
  lowStockThreshold: string;
  /** See `ProductPricingDialog`'s `trigger`: opens the dialog from a menu row. */
  trigger?: (openDialog: () => void) => React.ReactNode;
}) {
  const [open, setOpen] = React.useState(false);
  const [threshold, setThreshold] = React.useState(lowStockThreshold);
  const { pending, run } = useRun(() => setOpen(false));

  return (
    <>
      {trigger ? (
        trigger(() => setOpen(true))
      ) : (
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          <Pencil className="size-3.5" /> Stock alert
        </Button>
      )}
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Stock alert"
        description="The default low-stock threshold for this product. A variant's own threshold overrides it; clearing an override restores this default. Leave empty for no warning."
        mobileDefaultHeight={0.4}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              onClick={() =>
                run(() =>
                  updateProductStockPolicyAction({
                    productId,
                    lowStockThreshold: threshold.trim() === '' ? null : Number(threshold),
                  }),
                )
              }
            >
              Save
            </Button>
          </>
        }
      >
        <div className="grid gap-3">
          <div className="space-y-1.5">
            <Label htmlFor="policy-threshold" className="text-xs">
              Low-stock threshold (product default)
            </Label>
            <Input id="policy-threshold" inputMode="numeric" value={threshold} onChange={(event) => setThreshold(event.target.value)} placeholder="No warning" />
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}

/** Which image-capable attribute supplies a variant photo, in this product's order. */
export function AttributePriorityDialog({
  productId,
  attributes,
}: {
  productId: string;
  attributes: Array<{ attributeId: string; name: string; imagePriority: number; supportsImages: boolean; hasImages: boolean }>;
}) {
  const ordered = [...attributes].sort((left, right) => left.imagePriority - right.imagePriority || left.attributeId.localeCompare(right.attributeId));
  const [open, setOpen] = React.useState(false);
  const [order, setOrder] = React.useState(ordered.map((attribute) => attribute.attributeId));
  const { pending, run } = useRun(() => setOpen(false));

  React.useEffect(() => {
    if (open) setOrder(ordered.map((attribute) => attribute.attributeId));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const move = (id: string, direction: -1 | 1) => {
    setOrder((current) => {
      const index = current.indexOf(id);
      const next = index + direction;
      if (index < 0 || next < 0 || next >= current.length) return current;
      const copy = [...current];
      [copy[index], copy[next]] = [copy[next], copy[index]];
      return copy;
    });
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <Pencil className="size-3.5" /> Image priority
      </Button>
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title="Variant image priority"
        description="The first attribute in this list with a photo decides the variant photo. This order belongs to this product only."
        mobileDefaultHeight={0.7}
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              loading={pending}
              onClick={() =>
                run(() =>
                  setAttributeImagePriorityAction({
                    productId,
                    priorities: order.map((attributeId, index) => ({ attributeId, imagePriority: index })),
                  }),
                )
              }
            >
              Save order
            </Button>
          </>
        }
      >
        <ol className="space-y-2">
          {order.map((attributeId, index) => {
            const attribute = ordered.find((candidate) => candidate.attributeId === attributeId);
            if (!attribute) return null;
            return (
              <li key={attributeId} className="flex items-center justify-between gap-2 rounded-lg border p-2">
                <div className="min-w-0">
                  <p className="text-sm font-medium">
                    {index + 1}. {attribute.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {attribute.supportsImages ? 'Can carry photos' : 'Not image-capable — ignored'}
                    {attribute.hasImages ? '' : ' · no photo saved yet'}
                  </p>
                </div>
                <div className="flex gap-1">
                  <Button size="sm" variant="ghost" onClick={() => move(attributeId, -1)} disabled={index === 0}>
                    ↑
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => move(attributeId, 1)} disabled={index === order.length - 1}>
                    ↓
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
        {attributes.some((attribute) => !attribute.supportsImages) ? (
          <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
            <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            Only attributes marked “can supply photos” in Catalogue Settings take part.
          </p>
        ) : null}
      </ResponsiveDialog>
    </>
  );
}

/** Shared reason textarea, used by dialogs that need more explanation. */
export function ReasonField({ value, onChange, id }: { value: string; onChange: (value: string) => void; id: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        Reason (optional)
      </Label>
      <Textarea id={id} value={value} onChange={(event) => onChange(event.target.value)} rows={2} maxLength={500} />
    </div>
  );
}
