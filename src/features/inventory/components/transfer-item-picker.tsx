"use client";

import * as React from "react";
import { ChevronDown, ChevronRight, PackageSearch, Search } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { searchVariantsAction, type PickerVariant } from "@/features/catalogue/picker-actions";
import { formatMoney } from "@/lib/money";
import { cn } from "@/lib/utils";

/** A picked variant: `id` is the variant id, which is what transfers store. */
export type PickedTransferItem = {
  id: string;
  productId: string;
  sku: string;
  title: string;
  variantLabel: string | null;
  imageUrl: string | null;
  available: number;
  price: string;
};

function toPickedTransferItem(variant: PickerVariant): PickedTransferItem {
  return {
    id: variant.id,
    productId: variant.productId,
    sku: variant.sku,
    title: variant.productTitle,
    variantLabel: variant.variantLabel,
    imageUrl: variant.imageUrl,
    available: variant.available,
    price: variant.price,
  };
}

type Group = {
  productId: string;
  title: string;
  imageUrl: string | null;
  variants: PickedTransferItem[];
};

/**
 * Transfer picker, shaped like the purchase picker.
 *
 * Staff think in products ("move the Speedline shoe"), then in variants
 * ("three 40s, two 41s"). So the search returns base products that expand into
 * their variants with the sending store's availability and a quantity field
 * per variant — the same expandable list used when buying, instead of a flat
 * SKU list that made a five-size shoe look like five unrelated items.
 */
export function TransferItemPicker({
  storeId,
  excludeIds,
  onAdd,
}: {
  storeId: string | null;
  excludeIds: string[];
  onAdd: (items: Array<{ item: PickedTransferItem; quantity: number }>) => void;
}) {
  const [query, setQuery] = React.useState("");
  const [debounced, setDebounced] = React.useState("");
  const [loading, setLoading] = React.useState(false);
  const [results, setResults] = React.useState<PickedTransferItem[]>([]);
  const [error, setError] = React.useState<string | null>(null);
  const [expanded, setExpanded] = React.useState<string[]>([]);
  const [quantities, setQuantities] = React.useState<Record<string, string>>(
    {},
  );

  React.useEffect(() => {
    const handle = setTimeout(() => setDebounced(query.trim()), 220);
    return () => clearTimeout(handle);
  }, [query]);

  React.useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    void searchVariantsAction({ query: debounced, storeId }).then(
      (result) => {
        if (cancelled) return;
        setLoading(false);
        if (result.ok) {
          setResults(result.data.map(toPickedTransferItem));
          return;
        }
        setError(result.error);
        setResults([]);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [debounced, storeId]);

  const groups = React.useMemo<Group[]>(() => {
    const map = new Map<string, Group>();
    for (const item of results) {
      const existing = map.get(item.productId);
      if (existing) {
        existing.variants.push(item);
        continue;
      }
      map.set(item.productId, {
        productId: item.productId,
        title: item.title,
        imageUrl: item.imageUrl,
        variants: [item],
      });
    }
    return [...map.values()];
  }, [results]);

  const add = (group: Group) => {
    const picked = group.variants
      .filter((variant) => !excludeIds.includes(variant.id))
      .map((variant) => ({
        item: variant,
        quantity: Number(quantities[variant.id]) || 0,
      }))
      .filter((entry) => entry.quantity > 0);
    if (picked.length === 0) return;
    onAdd(picked);
    setQuantities((current) => {
      const next = { ...current };
      for (const entry of picked) delete next[entry.item.id];
      return next;
    });
  };

  return (
    <div className="space-y-2">
      <div className="relative">
        <Search
          className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden
        />
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search products or SKUs to move…"
          className="pl-8"
          aria-label="Search products to transfer"
        />
      </div>

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, index) => (
            <Skeleton key={index} className="h-12 w-full" />
          ))}
        </div>
      ) : error ? (
        <p className="py-3 text-sm text-destructive">{error}</p>
      ) : groups.length === 0 ? (
        <p className="py-3 text-sm text-muted-foreground">
          No products match. Only active variants appear here.
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {groups.map((group) => {
            const isOpen = expanded.includes(group.productId);
            const chosen = group.variants.reduce(
              (total, variant) => total + (Number(quantities[variant.id]) || 0),
              0,
            );
            return (
              <li key={group.productId}>
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((current) =>
                      isOpen
                        ? current.filter((id) => id !== group.productId)
                        : [...current, group.productId],
                    )
                  }
                  aria-expanded={isOpen}
                  className="flex w-full items-center gap-2.5 px-3 py-2 text-left hover:bg-accent/40"
                >
                  {isOpen ? (
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                  ) : (
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  )}
                  {group.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={group.imageUrl}
                      alt=""
                      className="size-9 shrink-0 rounded border object-cover"
                    />
                  ) : (
                    <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                      <PackageSearch className="size-4" aria-hidden />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">
                      {group.title}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {group.variants.length} variant
                      {group.variants.length === 1 ? "" : "s"}
                    </span>
                  </span>
                  {chosen > 0 ? (
                    <Badge variant="info">{chosen} to move</Badge>
                  ) : null}
                </button>

                {isOpen ? (
                  <div className="divide-y border-t bg-muted/10">
                    {group.variants.map((variant) => {
                      const already = excludeIds.includes(variant.id);
                      return (
                        <div
                          key={variant.id}
                          className="flex flex-wrap items-center gap-2 px-3 py-2 pl-9"
                        >
                          {variant.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={variant.imageUrl}
                              alt=""
                              className="size-8 shrink-0 rounded border object-cover"
                            />
                          ) : null}
                          <div className="min-w-0 flex-1">
                            <p className="break-words text-sm">
                              {variant.variantLabel ?? "Default"}
                            </p>
                            <p className="font-mono text-[11px] text-muted-foreground">
                              {variant.sku}
                            </p>
                          </div>
                          <Badge
                            variant={
                              variant.available > 0
                                ? "secondary"
                                : "destructive"
                            }
                            className="shrink-0"
                          >
                            {variant.available > 0
                              ? `${variant.available} available`
                              : "none here"}
                          </Badge>
                          <span className="w-20 shrink-0 text-right text-xs tabular-nums text-muted-foreground">
                            {formatMoney(variant.price)}
                          </span>
                          {already ? (
                            <Badge variant="outline" className="shrink-0">
                              On transfer
                            </Badge>
                          ) : (
                            <Input
                              value={quantities[variant.id] ?? ""}
                              onChange={(event) =>
                                setQuantities((current) => ({
                                  ...current,
                                  [variant.id]: event.target.value.replace(
                                    /[^\d]/g,
                                    "",
                                  ),
                                }))
                              }
                              inputMode="numeric"
                              placeholder="Qty"
                              className="h-8 w-16 shrink-0 text-right tabular-nums"
                              aria-label={`Transfer quantity for ${variant.sku}`}
                            />
                          )}
                        </div>
                      );
                    })}
                    <div className="flex items-center justify-end gap-2 px-3 py-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => add(group)}
                        disabled={chosen === 0}
                        className={cn(chosen === 0 && "opacity-60")}
                      >
                        Add{" "}
                        {chosen > 0
                          ? `${chosen} unit${chosen === 1 ? "" : "s"}`
                          : "variants"}
                      </Button>
                    </div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
