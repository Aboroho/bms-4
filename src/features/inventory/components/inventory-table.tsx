"use client";

import * as React from "react";
import Link from "next/link";
import {
  ChevronDown,
  ChevronRight,
  Package,
  TriangleAlert,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { cn } from "@/lib/utils";
import { formatMoney } from "@/lib/money";
import type {
  ProductStockRow,
  StockStatus,
  VariantStock,
} from "@/features/inventory/stock-list";

const STATUS_LABEL: Record<StockStatus, string> = {
  NEGATIVE: "Negative stock",
  OUT: "Out of stock",
  LOW: "Low stock",
  NORMAL: "Available",
};

const STATUS_VARIANT: Record<StockStatus, "destructive" | "warning" | "success"> = {
  NEGATIVE: "destructive",
  OUT: "destructive",
  LOW: "warning",
  NORMAL: "success",
};

/** Same readable status chip on desktop and mobile. */
function StockIndicator({
  status,
  compact = false,
}: {
  status: StockStatus;
  compact?: boolean;
}) {
  return (
    <Badge
      variant={STATUS_VARIANT[status]}
      className={cn(compact && "px-1.5 py-0 text-[10px]")}
    >
      {status === "NEGATIVE" ? <TriangleAlert className="size-3" /> : null}
      {STATUS_LABEL[status]}
    </Badge>
  );
}

/** Colours available stock the same way the indicator reads. */
function availableClass(available: number) {
  if (available < 0) return "text-destructive font-semibold";
  if (available === 0) return "text-warning-foreground font-medium";
  return "text-success font-medium";
}

function StockByStore({ variant }: { variant: VariantStock }) {
  if (variant.byStore.length === 0) return null;
  return (
    <div className="mt-2 overflow-hidden rounded-md border">
      <table className="w-full text-xs">
        <thead className="bg-muted/40 text-muted-foreground">
          <tr>
            <th className="px-2 py-1 text-left font-medium">Store</th>
            <th className="px-2 py-1 text-right font-medium">On-hand</th>
            <th className="px-2 py-1 text-right font-medium">Reserved</th>
            <th className="px-2 py-1 text-right font-medium">Available</th>
          </tr>
        </thead>
        <tbody>
          {variant.byStore.map((store) => (
            <tr key={store.storeId} className="border-t">
              <td className="px-2 py-1">{store.storeName}</td>
              <td className="px-2 py-1 text-right tabular-nums">{store.onHand}</td>
              <td className="px-2 py-1 text-right tabular-nums">{store.reserved}</td>
              <td className={cn("px-2 py-1 text-right tabular-nums", availableClass(store.available))}>
                {store.available}
              </td>
            </tr>
          ))}
          <tr className="border-t bg-muted/30 font-semibold">
            <td className="px-2 py-1">{variant.byStoreTotalLabel}</td>
            <td className="px-2 py-1 text-right tabular-nums">{variant.byStoreTotal.onHand}</td>
            <td className="px-2 py-1 text-right tabular-nums">{variant.byStoreTotal.reserved}</td>
            <td className={cn("px-2 py-1 text-right tabular-nums", availableClass(variant.byStoreTotal.available))}>
              {variant.byStoreTotal.available}
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function InventoryTable({
  rows,
  showCosts,
  showInTransit,
  canAdjust,
  canTransfer,
}: {
  rows: ProductStockRow[];
  showCosts: boolean;
  /** In Transit only exists in the consolidated All-stores view. */
  showInTransit: boolean;
  canAdjust: boolean;
  canTransfer: boolean;
}) {
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  const toggle = (productId: string) =>
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(productId)) next.delete(productId);
      else next.add(productId);
      return next;
    });

  return (
    <>
      {/*
       * Phones get their own inventory view. This table has nine columns, half
       * of them numbers that only mean something with their heading; scrolling
       * it sideways meant reading a figure with its label off-screen. The card
       * keeps the two numbers that decide whether to act (available and stock
       * state) beside the product, and puts the rest behind a disclosure that
       * also carries the per-variant breakdown and the actions.
       */}
      <div className="space-y-2 md:hidden">
        {rows.map((row) => (
          <MobileProductCard
            key={row.productId}
            row={row}
            showCosts={showCosts}
            showInTransit={showInTransit}
            canAdjust={canAdjust}
            canTransfer={canTransfer}
          />
        ))}
      </div>

      <div className="hidden max-h-[calc(100vh-19rem)] overflow-auto rounded-xl border bg-card md:block">
      <Table>
        {/*
          Sticky header. A busy shop scrolls through dozens of products; the
          column meanings must stay on screen or a number gets misread.
        */}
        <TableHeader className="sticky top-0 z-10 bg-card [&_tr]:bg-muted/60">
          <TableRow className="hover:bg-muted/60">
            <TableHead className="pl-3">Product</TableHead>
            <TableHead className="text-right">On-hand</TableHead>
            <TableHead className="text-right">Reserved</TableHead>
            <TableHead className="text-right">Available</TableHead>
            <TableHead className="text-right">Pending Inspection</TableHead>
            <TableHead className="text-right">Damaged</TableHead>
            {showInTransit ? (
              <TableHead className="text-right">In Transit</TableHead>
            ) : null}
            <TableHead>Stock status</TableHead>
            {showCosts ? <TableHead className="text-right">Stock value</TableHead> : null}
            <TableHead className="text-right">Actions</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((row) => {
            const isOpen = expanded.has(row.productId);
            return (
              <React.Fragment key={row.productId}>
                <TableRow className="align-top">
                  <TableCell className="pl-3">
                    <button
                      type="button"
                      onClick={() => toggle(row.productId)}
                      className="flex min-w-0 items-start gap-2 text-left"
                    >
                      {isOpen ? (
                        <ChevronDown className="mt-1 size-4 shrink-0 text-muted-foreground" />
                      ) : (
                        <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" />
                      )}
                      {row.imageUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img loading="lazy" decoding="async"
                          src={row.imageUrl}
                          alt=""
                          className="size-8 rounded border object-cover"
                        />
                      ) : (
                        <span className="flex size-8 items-center justify-center rounded border bg-muted text-muted-foreground">
                          <Package className="size-3.5" />
                        </span>
                      )}
                      <span className="min-w-0">
                        <span className="block truncate text-sm font-medium">
                          {row.title}
                        </span>
                        <span className="block font-mono text-xs text-muted-foreground">
                          {row.baseSku}
                        </span>
                      </span>
                    </button>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.onHand}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.reserved}
                  </TableCell>
                  <TableCell
                    className={cn(
                      "text-right tabular-nums",
                      availableClass(row.available),
                    )}
                  >
                    {row.available}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.pendingInspection}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {row.damaged}
                  </TableCell>
                  {showInTransit ? (
                    <TableCell className="text-right tabular-nums">
                      {row.inTransit}
                    </TableCell>
                  ) : null}
                  <TableCell>
                    <span
                      title={`${row.statusCounts.NEGATIVE} negative · ${row.statusCounts.OUT} out of stock · ${row.statusCounts.LOW} low stock · ${row.statusCounts.NORMAL} available`}
                    >
                      <StockIndicator status={row.status} />
                    </span>
                  </TableCell>
                  {showCosts ? (
                    <TableCell className="text-right">
                      <StockValueChip value={row.stockValue} available={row.available} />
                    </TableCell>
                  ) : null}
                  <TableCell className="text-right">
                    <div className="flex items-center justify-end gap-1">
                      {canAdjust ? (
                        <Button asChild size="sm" variant="warning">
                          <Link
                            href={`/inventory/adjustments/new?productId=${row.productId}`}
                          >
                            Adjust
                          </Link>
                        </Button>
                      ) : null}
                      {canTransfer ? (
                        <Button asChild size="sm" variant="soft">
                          <Link
                            href={`/transfers/new?productId=${row.productId}`}
                          >
                            Transfer
                          </Link>
                        </Button>
                      ) : null}
                      <Button asChild size="sm" variant="outline">
                        <Link href={`/products/${row.productId}`}>
                          View product
                        </Link>
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>

                {isOpen
                  ? row.variants.map((variant) => (
                      <TableRow
                        key={variant.stockItemId}
                        className="bg-muted/20 align-top"
                      >
                        <TableCell className="pl-11">
                          <div className="flex items-start gap-2">
                            {variant.imageUrl ? (
                              // eslint-disable-next-line @next/next/no-img-element
                              <img loading="lazy" decoding="async"
                                src={variant.imageUrl}
                                alt=""
                                className="size-8 shrink-0 rounded border object-cover"
                              />
                            ) : (
                              <span className="flex size-8 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                                <Package className="size-3.5" aria-hidden />
                              </span>
                            )}
                            <div className="min-w-0">
                              <span className="block font-mono text-xs text-muted-foreground">
                                {variant.sku}
                              </span>
                              <span className="mt-1 flex flex-wrap gap-1">
                                {variant.attributes.length === 0 ? (
                                  <span className="text-xs text-muted-foreground">
                                    No attributes
                                  </span>
                                ) : (
                                  variant.attributes.map((attribute) => (
                                    <Badge
                                      key={attribute}
                                      variant="outline"
                                      className="text-[10px]"
                                    >
                                      {attribute}
                                    </Badge>
                                  ))
                                )}
                              </span>
                              <StockByStore variant={variant} />
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {variant.onHand}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {variant.reserved}
                        </TableCell>
                        <TableCell
                          className={cn(
                            "text-right tabular-nums",
                            availableClass(variant.available),
                          )}
                        >
                          {variant.available}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {variant.pendingInspection}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {variant.damaged}
                        </TableCell>
                        {showInTransit ? (
                          <TableCell className="text-right tabular-nums">
                            —
                          </TableCell>
                        ) : null}
                        <TableCell>
                          <StockIndicator status={variant.status} compact />
                        </TableCell>
                        {showCosts ? (
                          <TableCell className="text-right">
                            <StockValueChip value={variant.stockValue} available={variant.available} compact />
                          </TableCell>
                        ) : null}
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            {canAdjust ? (
                              <Button asChild size="sm" variant="warning">
                                <Link
                                  href={`/inventory/adjustments/new?variantId=${variant.stockItemId}`}
                                >
                                  Adjust
                                </Link>
                              </Button>
                            ) : null}
                            {canTransfer ? (
                              <Button asChild size="sm" variant="soft">
                                <Link
                                  href={`/transfers/new?variantId=${variant.stockItemId}`}
                                >
                                  Transfer
                                </Link>
                              </Button>
                            ) : null}
                            <Button asChild size="sm" variant="outline">
                              <Link
                                href={`/inventory/variants/${variant.stockItemId}/movements`}
                              >
                                Movement history
                              </Link>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))
                  : null}
              </React.Fragment>
            );
          })}
        </TableBody>
      </Table>
      {!showCosts ? null : (
        <p className="border-t px-3 py-2 text-xs text-muted-foreground">
          Inventory value is shown above using Average Cost.
        </p>
      )}
      </div>
    </>
  );
}

/**
 * One product on a phone: photo, name, the figures that decide an action, then a
 * disclosure with everything the desktop columns would have shown.
 */
export function MobileProductCard({
  row,
  showCosts,
  showInTransit,
  canAdjust,
  canTransfer,
  defaultOpen = false,
  showCatalogueLink = true,
}: {
  row: ProductStockRow;
  showCosts: boolean;
  showInTransit: boolean;
  canAdjust: boolean;
  canTransfer: boolean;
  defaultOpen?: boolean;
  /** Show a clear link to the product catalogue page. */
  showCatalogueLink?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  return (
    <div className="rounded-xl border bg-card">
      <div className="flex items-start gap-2.5 p-3">
        {row.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img loading="lazy" decoding="async" src={row.imageUrl} alt="" className="size-10 shrink-0 rounded border object-cover" />
        ) : (
          <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
            <Package className="size-4" aria-hidden />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-medium">{row.title}</p>
              <p className="break-all font-mono text-xs text-muted-foreground">{row.baseSku}</p>
            </div>
            {showCatalogueLink ? (
              <Link
                href={`/products/${row.productId}`}
                className="shrink-0 text-xs font-medium text-primary underline-offset-4 hover:underline"
              >
                View product
              </Link>
            ) : null}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
            <StockIndicator status={row.status} compact />
            <span className={cn('text-xs font-medium tabular-nums', availableClass(row.available))}>
              {row.available} available
            </span>
          </div>
        </div>
        {showCosts ? <StockValueChip value={row.stockValue} available={row.available} compact /> : null}
      </div>

      <button
        type="button"
        onClick={() => setOpen((current) => !current)}
        aria-expanded={open}
        className="flex w-full items-center justify-center gap-1.5 border-t bg-muted/30 px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        {open ? 'Hide stock detail' : 'Stock detail and actions'}
      </button>

      {open ? (
        <div className="space-y-3 border-t bg-muted/20 p-3">
          <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-sm">
            <StockFigure label="On hand" value={row.onHand} />
            <StockFigure label="Reserved" value={row.reserved} />
            <StockFigure label="Available" value={row.available} highlight={availableClass(row.available)} />
            <StockFigure label="Pending inspection" value={row.pendingInspection} />
            <StockFigure label="Damaged" value={row.damaged} />
            {showInTransit ? <StockFigure label="In transit" value={row.inTransit} /> : null}
          </dl>

          {row.variants.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">Variants</p>
              {row.variants.map((variant) => (
                <div key={variant.stockItemId} className="rounded-lg border bg-card p-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="break-all font-mono text-xs">{variant.sku}</p>
                      {variant.attributes.length > 0 ? (
                        <p className="mt-0.5 flex flex-wrap gap-1">
                          {variant.attributes.map((attribute) => (
                            <Badge key={attribute} variant="outline" className="text-[10px]">
                              {attribute}
                            </Badge>
                          ))}
                        </p>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1">
                      <StockIndicator status={variant.status} compact />
                      <span className={cn('text-xs font-medium tabular-nums', availableClass(variant.available))}>
                        {variant.available} available
                      </span>
                    </div>
                  </div>
                  <StockByStore variant={variant} />
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {canAdjust ? (
                      <Button asChild size="sm" variant="warning" className="h-8">
                        <Link href={`/inventory/adjustments/new?variantId=${variant.stockItemId}`}>Adjust</Link>
                      </Button>
                    ) : null}
                    {canTransfer ? (
                      <Button asChild size="sm" variant="soft" className="h-8">
                        <Link href={`/transfers/new?variantId=${variant.stockItemId}`}>Transfer</Link>
                      </Button>
                    ) : null}
                    <Button asChild size="sm" variant="outline" className="h-8">
                      <Link href={`/inventory/variants/${variant.stockItemId}/movements`}>Movements</Link>
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : null}

          <div className="flex flex-wrap gap-1.5">
            {canAdjust ? (
              <Button asChild size="sm" variant="warning" className="h-8">
                <Link href={`/inventory/adjustments/new?productId=${row.productId}`}>Adjust</Link>
              </Button>
            ) : null}
            {canTransfer ? (
              <Button asChild size="sm" variant="soft" className="h-8">
                <Link href={`/transfers/new?productId=${row.productId}`}>Transfer</Link>
              </Button>
            ) : null}
            {showCatalogueLink ? (
              <Button asChild size="sm" variant="outline" className="h-8">
                <Link href={`/products/${row.productId}`}>View product</Link>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function StockFigure({ label, value, highlight }: { label: string; value: number; highlight?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-[11px] uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className={cn('tabular-nums', highlight ?? 'text-foreground')}>{value}</dd>
    </div>
  );
}

/**
 * Average-cost value for a product, inside a colour-coded chip: green when it is
 * healthy stock, amber when the units are running out, red when there is
 * nothing sellable left to count. A plain number in a cell made it look like
 * just another quantity column.
 */
function StockValueChip({
  value,
  available,
  compact,
}: {
  value: number;
  available: number;
  compact?: boolean;
}) {
  const tone =
    available <= 0
      ? "border-destructive/40 bg-destructive/10 text-destructive"
      : available <= 5
        ? "border-warning/40 bg-warning/15 text-warning-foreground dark:text-warning"
        : "border-success/40 bg-success/15 text-success";
  return (
    <span
      title={`${formatMoney(value)} inventory value at Average Cost`}
      className={cn(
        "inline-flex items-center rounded-full border font-medium tabular-nums",
        compact ? "px-2 py-0.5 text-[11px]" : "px-2.5 py-1 text-xs",
        tone,
      )}
    >
      {formatMoney(value)}
    </span>
  );
}
