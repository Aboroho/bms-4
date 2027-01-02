"use client";
import { PreviewableImage } from '@/components/shared/image-preview';

import * as React from "react";
import { ChevronDown, ChevronRight, PackageSearch, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export type DraftVariant = {
  /** Set when the line already exists and is being edited (policy §3.7). */
  lineId?: string | null;
  /** received + lost on the existing line: ordered can never fall below it. */
  minQuantity?: number;
  stockItemId: string;
  sku: string;
  label: string;
  chips: string[];
  /**
   * The variant's attribute values, tagged with the attribute that defines
   * them (order irrelevant). Drives the shared purchase variant ordering;
   * absent on legacy drafts, where the SKU-based fallback applies.
   */
  attributes?: Array<{ attributeId: string; value: string }>;
  /** Variant photo, or the product photo when the variant has none. */
  imageUrl: string | null;
  /** Cost the variant falls back to when the line leaves its cost blank. */
  defaultUnitCost: string | null;
  quantity: string;
  unitCost: string;
  /**
   * True once this variant's cost was typed by hand. The base cost fills the
   * others in and leaves this one alone — that is what "override unless changed
   * manually" means, and it survives the base field being edited again.
   */
  costLocked?: boolean;
};

export type DraftProduct = {
  productId: string;
  title: string;
  baseSku: string;
  /** Product photo, shown on the collapsed row. */
  imageUrl: string | null;
  categoryName: string;
  brandName: string | null;
  /** Product-level cost typed by the buyer; defaults its variants on this purchase only. */
  baseCost: string;
  /**
   * The product's attribute axes (any order) — the source of the generation
   * precedence the variant sorter projects values onto. Absent on legacy
   * drafts; the sorter then falls back to the SKU.
   */
  attributes?: Array<{ attributeId: string; imagePriority: number }>;
  variants: DraftVariant[];
};

/** Money maths kept local to the editor so the parent only sees final numbers. */
function amountOf(quantity: string, cost: string): number {
  const q = Number(quantity);
  const c = Number(cost);
  if (!quantity || !cost || !Number.isFinite(q) || !Number.isFinite(c))
    return 0;
  return Math.round(q * c * 100) / 100;
}

export function productQuantity(product: DraftProduct): number {
  return product.variants.reduce(
    (total, variant) => total + (Number(variant.quantity) || 0),
    0,
  );
}

/** Lines with a zero quantity are never saved, so they are not valued either. */
export function productValue(product: DraftProduct): number {
  return product.variants.reduce(
    (total, variant) =>
      total +
      (Number(variant.quantity) > 0
        ? amountOf(variant.quantity, variant.unitCost)
        : 0),
    0,
  );
}

/** True when at least one variant anywhere carries a real quantity. */
export function hasAnyQuantity(products: DraftProduct[]): boolean {
  return products.some((product) =>
    product.variants.some((variant) => Number(variant.quantity) > 0),
  );
}

/**
 * The purchase product list (spec 5, "Purchase product list").
 *
 * One expandable row per base product, with a variant table underneath. The
 * base cost is a convenience default for this purchase only — it is written
 * onto the lines the buyer actually fills in, never onto the product master.
 */
export function PurchaseProductList({
  products,
  onChange,
  readOnly = false,
  showCosts = true,
  lockCommittedLines = false,
}: {
  products: DraftProduct[];
  onChange: (next: DraftProduct[]) => void;
  readOnly?: boolean;
  showCosts?: boolean;
  /**
   * Policy §3.7 on an open purchase with receipts: a line that already has
   * received, lost or extra quantity cannot be removed and its variant is fixed,
   * but its ordered quantity can still be corrected down to received + lost.
   */
  lockCommittedLines?: boolean;
}) {
  const [expanded, setExpanded] = React.useState<string[]>(() =>
    products.map((product) => product.productId),
  );
  const [bulk, setBulk] = React.useState<{
    productId: string;
    quantity: string;
  } | null>(null);

  React.useEffect(() => {
    // Newly added products open by default; removals drop out of the set.
    setExpanded((current) => {
      const alive = current.filter((id) =>
        products.some((product) => product.productId === id),
      );
      const fresh = products
        .map((product) => product.productId)
        .filter((id) => !alive.includes(id));
      return [...alive, ...fresh];
    });
  }, [products]);

  const patchProduct = (productId: string, patch: Partial<DraftProduct>) =>
    onChange(
      products.map((product) =>
        product.productId === productId ? { ...product, ...patch } : product,
      ),
    );

  const patchVariant = (
    productId: string,
    stockItemId: string,
    patch: Partial<DraftVariant>,
  ) =>
    onChange(
      products.map((product) =>
        product.productId === productId
          ? {
              ...product,
              variants: product.variants.map((variant) =>
                variant.stockItemId === stockItemId
                  ? { ...variant, ...patch }
                  : variant,
              ),
            }
          : product,
      ),
    );

  /**
   * Apply a base cost to every variant that has not been costed by hand.
   *
   * This used to write only into variants whose cost was still empty, which
   * broke typing character by character: after the first keystroke the cost was
   * non-empty, so the rest of the number went nowhere and the variant kept a
   * single-digit cost while the base field showed the full amount. Now the base
   * cost is the source of truth for those variants, including on later edits,
   * and a variant is released from it the moment its own cost is typed.
   */
  const applyBaseCost = (productId: string, value: string) =>
    onChange(
      products.map((product) =>
        product.productId === productId
          ? {
              ...product,
              baseCost: value,
              variants: product.variants.map((variant) =>
                variant.costLocked ? variant : { ...variant, unitCost: value },
              ),
            }
          : product,
      ),
    );

  /** A typed variant cost wins from now on; clearing it hands control back. */
  const setVariantCost = (
    productId: string,
    stockItemId: string,
    value: string,
  ) =>
    onChange(
      products.map((product) =>
        product.productId === productId
          ? {
              ...product,
              variants: product.variants.map((variant) =>
                variant.stockItemId === stockItemId
                  ? { ...variant, unitCost: value, costLocked: value !== "" }
                  : variant,
              ),
            }
          : product,
      ),
    );

  if (products.length === 0) {
    return (
      <div className="rounded-lg border border-dashed p-8 text-center">
        <PackageSearch
          className="mx-auto mb-2 size-6 text-muted-foreground"
          aria-hidden
        />
        <p className="text-sm font-medium">No products yet</p>
        <p className="mt-1 text-xs text-muted-foreground">
          Use “Add products” to choose what you are buying.
        </p>
      </div>
    );
  }

  const allOpen = expanded.length >= products.length;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-end">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() =>
            setExpanded(
              allOpen ? [] : products.map((product) => product.productId),
            )
          }
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </Button>
      </div>
      {products.map((product) => {
        const isOpen = expanded.includes(product.productId);
        const quantity = productQuantity(product);
        const value = productValue(product);
        return (
          <div
            key={product.productId}
            className="overflow-hidden rounded-lg border"
          >
            <div className="flex flex-wrap items-center gap-3 bg-muted/30 px-3 py-2">
              <button
                type="button"
                onClick={() =>
                  setExpanded((current) =>
                    isOpen
                      ? current.filter((id) => id !== product.productId)
                      : [...current, product.productId],
                  )
                }
                className="flex min-w-0 flex-1 items-center gap-2 text-left"
                aria-expanded={isOpen}
              >
                {isOpen ? (
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                ) : (
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                )}
                {product.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={product.imageUrl}
                    alt=""
                    className="size-9 shrink-0 rounded border object-cover"
                  />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <PackageSearch className="size-4" aria-hidden />
                  </span>
                )}
                <span className="min-w-0">
                  <span className="block break-words text-sm font-medium">
                    {product.title}
                  </span>
                  <span className="block break-all font-mono text-xs text-muted-foreground">
                    {product.baseSku}
                  </span>
                </span>
              </button>

              {showCosts ? (
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  Base cost
                  <Input
                    value={product.baseCost}
                    onChange={(event) =>
                      applyBaseCost(
                        product.productId,
                        event.target.value.replace(/[^\d.]/g, ""),
                      )
                    }
                    inputMode="decimal"
                    placeholder="optional"
                    className="h-7 w-24 text-right tabular-nums"
                    aria-label={`Base purchase cost for ${product.baseSku}`}
                    disabled={readOnly}
                  />
                </label>
              ) : null}

              <span className="text-xs tabular-nums text-muted-foreground">
                <span className="font-medium text-foreground">{quantity}</span>{" "}
                units
              </span>
              {showCosts ? (
                <span className="text-xs tabular-nums text-muted-foreground">
                  ≈{" "}
                  <span className="font-medium text-foreground">
                    {value.toFixed(2)}
                  </span>
                </span>
              ) : null}
              {!readOnly && !(lockCommittedLines && product.variants.some((variant) => (variant.minQuantity ?? 0) > 0)) ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  onClick={() =>
                    onChange(
                      products.filter(
                        (candidate) =>
                          candidate.productId !== product.productId,
                      ),
                    )
                  }
                  aria-label={`Remove ${product.title} from this purchase`}
                >
                  <Trash2 className="size-3.5" />
                </Button>
              ) : null}
            </div>

            {isOpen ? (
              <div className="border-t">
                <div className="overflow-x-auto">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/10 hover:bg-muted/10">
                        <TableHead>Variant</TableHead>
                        <TableHead className="w-24 text-right">
                          Quantity
                        </TableHead>
                        {showCosts ? (
                          <TableHead className="w-28 text-right">
                            Unit cost
                          </TableHead>
                        ) : null}
                        {showCosts ? (
                          <TableHead className="w-28 text-right">
                            Line total
                          </TableHead>
                        ) : null}
                        <TableHead className="w-10" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {product.variants.map((variant) => {
                        const lineTotal =
                          Number(variant.quantity) > 0
                            ? amountOf(variant.quantity, variant.unitCost)
                            : null;
                        return (
                          <TableRow key={variant.stockItemId}>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <PreviewableImage
                                  src={variant.imageUrl}
                                  alt={`${variant.sku} image`}
                                  className="size-8 shrink-0 rounded"
                                  placeholder={
                                    <PackageSearch
                                      className="size-3.5"
                                      aria-hidden
                                    />
                                  }
                                />
                                <span className="font-mono text-xs text-muted-foreground">
                                  {variant.sku}
                                </span>
                                {variant.chips.length > 0 ? (
                                  variant.chips.map((chip) => (
                                    <Badge
                                      key={chip}
                                      variant="secondary"
                                      className="text-xs"
                                    >
                                      {chip}
                                    </Badge>
                                  ))
                                ) : variant.label !== "Default" ? (
                                  <Badge
                                    variant="secondary"
                                    className="text-xs"
                                  >
                                    {variant.label}
                                  </Badge>
                                ) : null}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Input
                                value={variant.quantity}
                                onChange={(event) =>
                                  patchVariant(
                                    product.productId,
                                    variant.stockItemId,
                                    {
                                      quantity: event.target.value.replace(
                                        /[^\d]/g,
                                        "",
                                      ),
                                    },
                                  )
                                }
                                inputMode="numeric"
                                placeholder="0"
                                min={(variant.minQuantity ?? 0) > 0 ? variant.minQuantity : undefined}
                                className="h-8 w-20 text-right tabular-nums"
                                aria-label={`Quantity for ${variant.sku}`}
                                disabled={readOnly}
                              />
                              {(variant.minQuantity ?? 0) > 0 ? (
                                <p className="mt-1 text-xs text-muted-foreground">
                                  min {variant.minQuantity} received/lost
                                </p>
                              ) : null}
                            </TableCell>
                            {showCosts ? (
                              <TableCell>
                                <Input
                                  value={variant.unitCost}
                                  onChange={(event) =>
                                    setVariantCost(
                                      product.productId,
                                      variant.stockItemId,
                                      event.target.value.replace(/[^\d.]/g, ""),
                                    )
                                  }
                                  inputMode="decimal"
                                  placeholder={
                                    variant.defaultUnitCost ?? "optional"
                                  }
                                  className="h-8 w-24 text-right tabular-nums placeholder:text-muted-foreground/60"
                                  aria-label={`Unit cost for ${variant.sku}`}
                                  disabled={readOnly}
                                />
                              </TableCell>
                            ) : null}
                            {showCosts ? (
                              <TableCell className="text-right tabular-nums text-sm">
                                {lineTotal === null ? (
                                  <span className="text-muted-foreground">
                                    —
                                  </span>
                                ) : (
                                  lineTotal.toFixed(2)
                                )}
                              </TableCell>
                            ) : null}
                            <TableCell>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-sm"
                                disabled={readOnly}
                                onClick={() =>
                                  patchProduct(product.productId, {
                                    variants: product.variants.filter(
                                      (candidate) =>
                                        candidate.stockItemId !==
                                        variant.stockItemId,
                                    ),
                                  })
                                }
                                aria-label={`Remove ${variant.sku} from this purchase`}
                              >
                                <Trash2 className="size-3.5" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
                {!readOnly ? (
                  <div className="flex flex-wrap items-center gap-2 border-t bg-muted/20 px-3 py-2">
                    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      Set quantity for all variants
                      <Input
                        value={
                          bulk?.productId === product.productId
                            ? bulk.quantity
                            : ""
                        }
                        onChange={(event) =>
                          setBulk({
                            productId: product.productId,
                            quantity: event.target.value.replace(/[^\d]/g, ""),
                          })
                        }
                        inputMode="numeric"
                        placeholder="0"
                        className="h-7 w-16 text-right tabular-nums"
                        aria-label={`Bulk quantity for ${product.title}`}
                      />
                    </label>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      disabled={
                        bulk?.productId !== product.productId ||
                        bulk.quantity === ""
                      }
                      onClick={() => {
                        if (!bulk || bulk.productId !== product.productId)
                          return;
                        const quantity = bulk.quantity;
                        onChange(
                          products.map((candidate) =>
                            candidate.productId === product.productId
                              ? {
                                  ...candidate,
                                  variants: candidate.variants.map(
                                    (variant) => ({ ...variant, quantity }),
                                  ),
                                }
                              : candidate,
                          ),
                        );
                      }}
                    >
                      Apply
                    </Button>
                  </div>
                ) : null}
                {showCosts ? (
                  <p className="border-t px-3 py-1.5 text-xs text-muted-foreground">
                    Base cost fills every variant whose cost you have not typed
                    yourself. A blank cost falls back to the variant’s own
                    purchase cost, then to the product’s — nothing here is
                    written to the product master.
                  </p>
                ) : null}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
