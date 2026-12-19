'use client';

import * as React from 'react';
import Link from 'next/link';
import { ChevronDown, ChevronRight, Package } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { cn } from '@/lib/utils';
import type { ProductStockRow } from '@/features/inventory/application/queries/stock-list';
import { StockByStore, StockIndicator, StockValueChip, availableClass } from '@/features/inventory/ui/components/inventory-indicators';
import { MobileProductCard } from '@/features/inventory/ui/components/mobile-product-card';

/** Desktop inventory table with expandable variant rows. */
export function InventoryTable({
  rows,
  showCosts,
  showInTransit,
  canAdjust,
  canTransfer,
  canViewMovements,
}: {
  rows: ProductStockRow[];
  showCosts: boolean;
  /** Transit is only meaningful in the consolidated All-stores view: a single
   *  store cannot see the other side of its transfers. */
  showInTransit: boolean;
  canAdjust: boolean;
  canTransfer: boolean;
  canViewMovements: boolean;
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
            canViewMovements={canViewMovements}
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
            <TableHead className="text-right">Booked</TableHead>
            <TableHead className="text-right">Available</TableHead>
            <TableHead className="text-right">Damaged</TableHead>
            {showInTransit ? (
              <TableHead className="text-right">In transit</TableHead>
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
                    {row.booked}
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
                      <React.Fragment key={variant.stockItemId}>
                      <TableRow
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
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {variant.onHand}
                        </TableCell>
                        <TableCell className="text-right tabular-nums">
                          {variant.booked}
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
                          {variant.damaged}
                        </TableCell>
                        {showInTransit ? (
                          <TableCell
                            className="text-right tabular-nums"
                            title={`${variant.incomingTransit} incoming · ${variant.outgoingTransit} outgoing`}
                          >
                            <span className="block">
                              {variant.incomingTransit + variant.outgoingTransit}
                            </span>
                            {variant.incomingTransit + variant.outgoingTransit > 0 ? (
                              <span className="block text-[10px] font-normal text-muted-foreground">
                                {variant.incomingTransit} in ·{" "}
                                {variant.outgoingTransit} out
                              </span>
                            ) : null}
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
                            {canViewMovements ? (
                              <Button asChild size="sm" variant="outline">
                                <Link
                                  href={`/inventory/variants/${variant.stockItemId}/movements`}
                                >
                                  Movement history
                                </Link>
                              </Button>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                      <TableRow className="bg-muted/10">
                        <TableCell
                          colSpan={8 + (showInTransit ? 1 : 0) + (showCosts ? 1 : 0)}
                          className="px-3 pb-3 pt-0 md:pl-11"
                        >
                          <StockByStore variant={variant} canViewMovements={canViewMovements} />
                        </TableCell>
                      </TableRow>
                      </React.Fragment>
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
