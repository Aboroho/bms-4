"use client";

import * as React from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight, PackageSearch } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PreviewableImage } from "@/components/shared/image-preview";

/**
 * One purchase line inside a detail-page product group. Every identity and
 * quantity here is the line's own — grouping only changes how rows are
 * presented, never which purchase line they refer to (extra-received
 * adjustments, receipt corrections and receipt editors keep working with
 * these same line ids elsewhere on the page).
 */
export type PurchaseDetailLineRow = {
  id: string;
  sku: string;
  variantLabel: string | null;
  title: string;
  productId: string;
  imageUrl: string | null;
  /** Attribute values in the product's generation precedence order. */
  chips: string[];
  orderedQuantity: number;
  receivedQuantity: number;
  lostQuantity: number;
  extraReceivedQuantity: number;
  pendingQuantity: number;
  draftReservedQuantity: number;
  /** Formatted unit cost, present only for cost-visible users. */
  unitCostText: string | null;
};

/** One base product's collapsible group on the purchase detail page. */
export type PurchaseDetailGroup = {
  productId: string;
  title: string;
  baseSku: string;
  imageUrl: string | null;
  lines: PurchaseDetailLineRow[];
};

/** Right-aligned labelled figure used in group summaries and line rows. */
function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return (
    <span className="inline-flex items-baseline gap-1 text-xs">
      <span className="text-muted-foreground">{label}</span>
      <span className={`font-medium tabular-nums ${tone ?? "text-foreground"}`}>{value}</span>
    </span>
  );
}

/**
 * The purchase detail "Lines" section: lines grouped by base product, each
 * group with a summary header and collapsible variant rows. Purely
 * presentational state (which groups are open) — collapsing never changes any
 * calculation, and the groups arrive in the shared purchase order (base SKU
 * asc, variants by generation attribute precedence) computed on the server.
 * Rows wrap instead of scrolling horizontally, so the section stays usable on
 * a phone.
 */
export function PurchaseDetailLines({ groups, showCosts }: { groups: PurchaseDetailGroup[]; showCosts: boolean }) {
  const [expanded, setExpanded] = React.useState<string[]>(() => groups.map((group) => group.productId));
  const allOpen = expanded.length >= groups.length;

  if (groups.length === 0) {
    return <p className="px-4 py-6 text-sm text-muted-foreground">This purchase has no lines.</p>;
  }

  return (
    <div className="space-y-2 p-2">
      <div className="flex items-center justify-end px-1">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setExpanded(allOpen ? [] : groups.map((group) => group.productId))}
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </Button>
      </div>
      {groups.map((group) => {
        const isOpen = expanded.includes(group.productId);
        const summary = group.lines.reduce(
          (totals, line) => ({
            ordered: totals.ordered + line.orderedQuantity,
            received: totals.received + line.receivedQuantity,
            lost: totals.lost + line.lostQuantity,
            pending: totals.pending + line.pendingQuantity,
            inDraft: totals.inDraft + line.draftReservedQuantity,
            extra: totals.extra + line.extraReceivedQuantity,
          }),
          { ordered: 0, received: 0, lost: 0, pending: 0, inDraft: 0, extra: 0 },
        );
        return (
          <div key={group.productId} className="overflow-hidden rounded-lg border">
            <div className="flex flex-wrap items-center gap-3 bg-muted/30 px-3 py-2">
              <button
                type="button"
                onClick={() =>
                  setExpanded((current) =>
                    isOpen ? current.filter((id) => id !== group.productId) : [...current, group.productId],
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
                {group.imageUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={group.imageUrl} alt="" className="size-9 shrink-0 rounded border object-cover" />
                ) : (
                  <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                    <PackageSearch className="size-4" aria-hidden />
                  </span>
                )}
                <span className="min-w-0">
                  <Link href={`/products/${group.productId}`} className="block break-words text-sm font-medium hover:underline">
                    {group.title}
                  </Link>
                  <span className="block break-all font-mono text-xs text-muted-foreground">{group.baseSku}</span>
                </span>
              </button>
              <Badge variant="outline" className="shrink-0">
                {group.lines.length} {group.lines.length === 1 ? "variant" : "variants"}
              </Badge>
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                <Stat label="Ordered" value={summary.ordered} />
                <Stat
                  label="Received"
                  value={
                    <>
                      {summary.received}
                      {summary.pending > 0 ? <Badge variant="warning" className="ml-1">{summary.pending} left</Badge> : null}
                    </>
                  }
                />
                <Stat label="Lost" value={summary.lost > 0 ? <span className="text-destructive">{summary.lost}</span> : "—"} />
                <Stat label="Pending" value={summary.pending} />
                <Stat label="In draft" value={summary.inDraft > 0 ? <Badge variant="info">{summary.inDraft}</Badge> : "—"} />
                <Stat label="Extra" value={summary.extra !== 0 ? <span className="text-amber-600">{summary.extra}</span> : "—"} />
              </span>
            </div>
            {isOpen ? (
              <div className="divide-y">
                {group.lines.map((line) => (
                  <div key={line.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 pl-6">
                    <PreviewableImage
                      src={line.imageUrl}
                      alt={`${line.sku} image`}
                      className="size-8 shrink-0 rounded"
                      placeholder={<PackageSearch className="size-3.5" aria-hidden />}
                    />
                    <Link href={`/products/${line.productId}`} className="min-w-0 flex-1 hover:underline">
                      <p className="break-all font-mono text-xs font-medium">{line.sku}</p>
                      <p className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
                        {line.variantLabel ? <span>{line.variantLabel}</span> : <span>Default</span>}
                        {line.chips.map((chip) => (
                          <Badge key={chip} variant="outline" className="px-1.5 py-0 text-[10px]">
                            {chip}
                          </Badge>
                        ))}
                      </p>
                    </Link>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 tabular-nums">
                      <Stat label="Ordered" value={line.orderedQuantity} />
                      <Stat label="Received" value={line.receivedQuantity} />
                      <Stat label="Lost" value={line.lostQuantity > 0 ? <span className="text-destructive">{line.lostQuantity}</span> : "—"} />
                      <Stat label="Pending" value={line.pendingQuantity} />
                      <Stat label="In draft" value={line.draftReservedQuantity > 0 ? <Badge variant="info">{line.draftReservedQuantity}</Badge> : "—"} />
                      <Stat label="Extra" value={line.extraReceivedQuantity !== 0 ? <span className="text-amber-600">{line.extraReceivedQuantity}</span> : "—"} />
                      {showCosts ? <Stat label="Unit cost" value={line.unitCostText ?? "—"} /> : null}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
