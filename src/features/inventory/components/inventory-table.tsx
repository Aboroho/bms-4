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
  NEGATIVE: "Negative",
  OUT: "Out of stock",
  LOW: "Low",
  NORMAL: "Normal",
};

const STATUS_VARIANT: Record<
  StockStatus,
  "destructive" | "warning" | "info" | "muted"
> = {
  NEGATIVE: "destructive",
  OUT: "warning",
  LOW: "info",
  NORMAL: "muted",
};

/** 1.9-style stock indicator: a dot plus label, coloured by severity. */
function StockIndicator({
  status,
  compact = false,
}: {
  status: StockStatus;
  compact?: boolean;
}) {
  if (status === "NEGATIVE") {
    return (
      <Badge variant="destructive" className="gap-1">
        <TriangleAlert className="size-3" />{" "}
        {compact ? "Negative" : STATUS_LABEL.NEGATIVE}
      </Badge>
    );
  }
  if (status === "NORMAL") {
    return compact ? (
      <span className="text-xs text-muted-foreground">Normal</span>
    ) : (
      <Badge variant="muted">Normal</Badge>
    );
  }
  return <Badge variant={STATUS_VARIANT[status]}>{STATUS_LABEL[status]}</Badge>;
}

/** Colours available stock the same way the indicator reads. */
function availableClass(available: number) {
  if (available < 0) return "text-destructive font-semibold";
  if (available === 0) return "text-warning-foreground font-medium";
  return "text-foreground";
}

function StockByStore({ variant }: { variant: VariantStock }) {
  if (variant.byStore.length <= 1) return null;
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
              <td className="px-2 py-1 text-right tabular-nums">
                {store.onHand}
              </td>
              <td className="px-2 py-1 text-right tabular-nums">
                {store.reserved}
              </td>
              <td
                className={cn(
                  "px-2 py-1 text-right tabular-nums",
                  availableClass(store.available),
                )}
              >
                {store.available}
              </td>
            </tr>
          ))}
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
    <div className="max-h-[calc(100vh-19rem)] overflow-auto rounded-xl border bg-card">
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
            <TableHead className="text-right">Stock value</TableHead>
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
                        <img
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
                      title={`${row.statusCounts.NEGATIVE} negative · ${row.statusCounts.OUT} out of stock · ${row.statusCounts.LOW} low · ${row.statusCounts.NORMAL} normal`}
                    >
                      <StockIndicator status={row.status} />
                    </span>
                  </TableCell>
                  <TableCell className="text-right">
                    <StockValueChip
                      value={row.stockValue}
                      available={row.available}
                    />
                  </TableCell>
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
                              <img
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
                        <TableCell className="text-right">
                          <StockValueChip
                            value={variant.stockValue}
                            available={variant.available}
                            compact
                          />
                        </TableCell>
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
  );
}

/**
 * What the shelf is worth, at cost, inside a colour-coded chip: green when it is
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
      title={`${formatMoney(value)} on hand at cost`}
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
