"use client";
import { PreviewableImage } from '@/components/shared/image-preview';

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  PackageSearch,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormStages, type FormStage } from "@/components/shared/form-stages";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { receivePurchaseAction } from "@/features/purchases/server/actions";
import { lineAmount, formatMoney, sum } from "@/lib/money";
import {
  purchaseAttributePrecedence,
  sortPurchaseProducts,
  sortPurchaseVariants,
} from "@/features/purchases/domain/purchase-sorting";

type ReceivableLine = {
  id: string;
  /** Groups the line under its base product, like the purchase itself. */
  productId: string;
  /** The base product's SKU — the shared purchase ordering key. */
  baseSku: string;
  snapshotSku: string;
  snapshotTitle: string;
  snapshotVariantLabel: string | null;
  imageUrl: string | null;
  chips: string[];
  /** The line's attribute values, tagged by attribute (order irrelevant). */
  attributes: Array<{ attributeId: string; value: string }>;
  /** The product's attribute axes, for the generation precedence. */
  productAttributes: Array<{ attributeId: string; imagePriority: number }>;
  /** Ordered quantity. */
  quantity: number;
  /** CONFIRMED received so far. */
  receivedQuantity: number;
  /** Written off as lost in air. */
  lostQuantity: number;
  /** Units held by active draft receipts (including this none yet). */
  draftReservedQuantity: number;
  /**
   * Available to draft now: ordered − confirmed received − lost − draft
   * reservations — the exact quantity the server validates against.
   */
  receivableQuantity: number;
  /** The purchase-order cost snapshot when the line carries one (fixed). */
  lockedUnitCost: string | null;
  reportedUnitCost: string | null;
};

type ReceivableProduct = {
  productId: string;
  title: string;
  /** The base product's SKU — the shared purchase ordering key. */
  baseSku: string;
  imageUrl: string | null;
  lines: ReceivableLine[];
};

/**
 * Full-page receiving workspace — stage 1 of the receipt lifecycle.
 *
 * A purchase can arrive in several shipments, so this page is built to be
 * revisited: each line shows ordered / confirmed received / lost / draft-
 * reserved, defaults the quantity to what is still receivable, and lets a
 * cost-visible user record the actual unit cost when the purchase line carries
 * none. Saving creates a DRAFT receipt: nothing moves in the warehouse until
 * the receipt is explicitly confirmed on the purchase page. The receiving
 * store is the purchase's own store and is not a choice (policy §3.2);
 * quantity beyond what is receivable is extra received and is recorded from
 * the purchase page instead (policy §3.3.2). Nothing is written until the
 * whole form is submitted, so a half-filled page is safe to abandon.
 */
export function ReceiveForm({
  purchaseId,
  vendorName,
  storeName,
  lines,
  showCosts,
  receivedAtDefault,
}: {
  purchaseId: string;
  vendorName: string;
  storeName: string;
  lines: ReceivableLine[];
  showCosts: boolean;
  receivedAtDefault: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [note, setNote] = React.useState("");
  const [receivedAt, setReceivedAt] = React.useState(receivedAtDefault);
  const [error, setError] = React.useState<string | null>(null);
  const [bulkCost, setBulkCost] = React.useState("");
  const [bulkCostError, setBulkCostError] = React.useState<string | null>(null);
  // Receiving mirrors the purchase: base products first, variants on expand.
  const grouped = React.useMemo<ReceivableProduct[]>(() => {
    const map = new Map<string, ReceivableProduct>();
    for (const line of lines) {
      const existing = map.get(line.productId);
      if (existing) {
        existing.lines.push(line);
        continue;
      }
      map.set(line.productId, {
        productId: line.productId,
        title: line.snapshotTitle,
        baseSku: line.baseSku,
        imageUrl: line.imageUrl,
        lines: [line],
      });
    }
    // The shared purchase order: products by base SKU, each product's lines by
    // their generation attribute precedence — identical to the create/edit
    // forms, regardless of the order lines were saved in. ReceivableLine
    // carries its SKU as snapshotSku, so project onto the sort key and unwrap.
    return sortPurchaseProducts([...map.values()]).map((product) => ({
      ...product,
      lines: sortPurchaseVariants(
        product.lines.map((line) => ({ line, sku: line.snapshotSku, attributes: line.attributes })),
        purchaseAttributePrecedence(product.lines[0]?.productAttributes ?? []),
      ).map(({ line }) => line),
    }));
  }, [lines]);
  const [expanded, setExpanded] = React.useState<string[]>(() =>
    grouped.map((product) => product.productId),
  );

  const [entries, setEntries] = React.useState<
    Record<string, { quantity: string; cost: string }>
  >(() =>
    Object.fromEntries(
      lines.map((line) => [
        line.id,
        {
          quantity: String(Math.max(line.receivableQuantity, 0)),
          // The purchase-order cost is the cost; nothing else may fill it.
          cost: line.lockedUnitCost ?? line.reportedUnitCost ?? "",
        },
      ]),
    ),
  );

  const rows = lines.map((line) => {
    const entry = entries[line.id] ?? { quantity: "0", cost: "" };
    const requested = Number(entry.quantity) || 0;
    const remaining = line.receivableQuantity;
    return {
      ...line,
      remaining,
      requested,
      over: Math.max(0, requested - remaining),
      cost: entry.cost,
      costError:
        showCosts &&
        !line.lockedUnitCost &&
        entry.cost !== "" &&
        !/^\d+(\.\d{1,2})?$/.test(entry.cost),
    };
  });

  const totalQuantity = rows.reduce(
    (total, row) =>
      total + (Number.isFinite(row.requested) ? row.requested : 0),
    0,
  );
  const hasOver = rows.some((row) => row.over > 0);
  const totalCost = sum(
    rows
      .filter((row) => row.requested > 0)
      .map((row) => lineAmount(row.requested, row.cost || "0")),
  );
  const invalid = rows.some(
    (row) =>
      row.costError || row.requested < 0 || !Number.isInteger(row.requested),
  );

  const setEntry = (
    id: string,
    patch: Partial<{ quantity: string; cost: string }>,
  ) =>
    setEntries((current) => ({
      ...current,
      [id]: { ...(current[id] ?? { quantity: "0", cost: "" }), ...patch },
    }));

  const fillRemaining = () =>
    setEntries((current) =>
      Object.fromEntries(
        lines.map((line) => [
          line.id,
          {
            ...(current[line.id] ?? { quantity: "0", cost: "" }),
            quantity: String(Math.max(line.receivableQuantity, 0)),
          },
        ]),
      ),
    );

  /*
   * Bulk cost: fills every line currently being received that has no
   * purchase-order cost. Lines with a purchase-order cost keep their stored
   * value — the server enforces that precedence regardless of what the browser
   * sends — and the goods value recalculates from the individual entries.
   */
  const applyBulkCost = () => {
    setBulkCostError(null);
    const value = bulkCost.trim();
    if (value === "" || !/^\d+(\.\d{1,2})?$/.test(value)) {
      setBulkCostError("Enter a valid amount like 1234.50.");
      return;
    }
    const eligible = rows.filter((row) => !row.lockedUnitCost);
    if (eligible.length === 0) {
      setBulkCostError("Every item already carries the purchase-order cost.");
      return;
    }
    setEntries((current) => ({
      ...current,
      ...Object.fromEntries(eligible.map((row) => [row.id, { ...(current[row.id] ?? { quantity: "0", cost: "" }), cost: value }])),
    }));
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (totalQuantity <= 0) {
      setError("Enter at least one received quantity.");
      return;
    }
    if (hasOver) {
      // Policy §3.2: a receipt can never exceed what is still receivable.
      // Surplus is extra received.
      setError(
        "A receipt cannot exceed the quantity still awaiting receipt. Record the surplus as extra received on the purchase page.",
      );
      return;
    }
    if (
      showCosts &&
      rows.some((row) => row.requested > 0 && !row.lockedUnitCost && row.cost === "")
    ) {
      setError(
        "Enter the unit cost for every line without a purchase-order cost. Costs set the stock value.",
      );
      return;
    }

    startTransition(async () => {
      const result = await receivePurchaseAction({
        purchaseId,
        receivedAt: receivedAt || null,
        note: note.trim() || null,
        idempotencyKey: `receive-${purchaseId}-${Date.now()}`,
        lines: rows
          .filter((row) => row.requested > 0)
          .map((row) => ({
            purchaseLineId: row.id,
            quantity: row.requested,
            // Lines with a purchase-order cost send no cost: the stored value
            // always wins, whatever the browser says.
            ...(!row.lockedUnitCost && showCosts ? { unitCost: row.cost || "0" } : {}),
          })),
      });
      if (result.ok) {
        toast.success(
          `Receipt ${result.data.code} saved as a draft. It moves stock into ${storeName} once it is confirmed.`,
        );
        router.push(`/purchases/${purchaseId}`);
        router.refresh();
        return;
      }
      setError(result.error);
    });
  };

  const stages: FormStage[] = [
    {
      id: "stage-delivery",
      label: "Delivery",
      hint: "When it arrived",
      done: Boolean(receivedAt),
    },
    {
      id: "stage-quantity",
      label: "Quantities",
      hint: `${totalQuantity} unit${totalQuantity === 1 ? "" : "s"}`,
      done: totalQuantity > 0,
      error: invalid && totalQuantity > 0,
    },
    {
      id: "stage-review",
      label: "Review",
      hint: "Save draft",
      done: false,
      error: Boolean(error),
    },
  ];

  return (
    <form onSubmit={submit} className="space-y-4">
      <FormStages stages={stages} />
      <Card id="stage-delivery" className="scroll-mt-32">
        <CardHeader>
          <CardTitle className="text-base">1. Delivery</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="receivedAt"
              className="text-xs font-medium text-muted-foreground"
            >
              Received on
            </label>
            <Input
              id="receivedAt"
              type="date"
              value={receivedAt}
              onChange={(event) => setReceivedAt(event.target.value)}
            />
          </div>
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">Receiving store</span>
            <p className="flex h-9 items-center rounded-md border bg-muted/40 px-3 text-sm">{storeName}</p>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <label
              htmlFor="note"
              className="text-xs font-medium text-muted-foreground"
            >
              Receiving note (optional)
            </label>
            <Input
              id="note"
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={`e.g. invoice from ${vendorName}`}
            />
          </div>
        </CardContent>
      </Card>

      <Card id="stage-quantity" className="scroll-mt-32">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">2. What arrived</CardTitle>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={fillRemaining}
          >
            Fill all with the remaining quantity
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          {lines.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              This purchase has no lines.
            </p>
          ) : null}
          {showCosts ? (
            <div className="flex flex-wrap items-end gap-2 rounded-lg border bg-muted/20 p-3">
              <label className="space-y-1 text-xs font-medium text-muted-foreground">
                Common unit cost
                <Input
                  id="bulk-cost"
                  inputMode="decimal"
                  className="w-28 tabular-nums"
                  value={bulkCost}
                  placeholder="0.00"
                  aria-invalid={Boolean(bulkCostError) || undefined}
                  onChange={(event) => {
                    setBulkCost(event.target.value.replace(/[^\d.]/g, ""));
                    setBulkCostError(null);
                  }}
                />
              </label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={applyBulkCost}
              >
                Apply to eligible items
              </Button>
              <p className="w-full text-xs text-muted-foreground sm:w-auto sm:flex-1">
                Fills every item being received that has no purchase-order cost. Items with a purchase-order cost keep it.
              </p>
              {bulkCostError ? (
                <p className="w-full text-xs text-destructive">{bulkCostError}</p>
              ) : null}
            </div>
          ) : null}
          <div className="flex justify-end">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() =>
                setExpanded((current) =>
                  current.length >= grouped.length
                    ? []
                    : grouped.map((product) => product.productId),
                )
              }
            >
              {expanded.length >= grouped.length
                ? "Collapse all"
                : "Expand all"}
            </Button>
          </div>
          {grouped.map((product) => {
            const isOpen = expanded.includes(product.productId);
            const remainingUnits = product.lines.reduce(
              (total, line) => total + Math.max(line.receivableQuantity, 0),
              0,
            );
            const receivingNow = product.lines.reduce(
              (total, line) =>
                total + (Number(entries[line.id]?.quantity) || 0),
              0,
            );
            return (
              <div
                key={product.productId}
                className="overflow-hidden rounded-lg border"
              >
                <button
                  type="button"
                  onClick={() =>
                    setExpanded((current) =>
                      isOpen
                        ? current.filter((id) => id !== product.productId)
                        : [...current, product.productId],
                    )
                  }
                  aria-expanded={isOpen}
                  className="flex w-full flex-wrap items-center gap-3 bg-muted/30 px-3 py-2 text-left"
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
                      className="size-10 shrink-0 rounded border object-cover"
                    />
                  ) : (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                      <PackageSearch className="size-4" aria-hidden />
                    </span>
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-medium">
                      {product.title}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {product.lines.length} variant
                      {product.lines.length === 1 ? "" : "s"} · {remainingUnits}{" "}
                      still to receive
                    </span>
                  </span>
                  {receivingNow > 0 ? (
                    <Badge variant="info" className="shrink-0">
                      {receivingNow} now
                    </Badge>
                  ) : null}
                </button>

                {isOpen ? (
                  <div className="divide-y border-t">
                    {product.lines.map((line) => {
                      const row = rows.find(
                        (candidate) => candidate.id === line.id,
                      )!;
                      const alreadyComplete = row.remaining <= 0;
                      return (
                        <div
                          key={line.id}
                          className="flex flex-wrap items-center gap-3 px-3 py-2.5"
                        >
                          <PreviewableImage
                            src={line.imageUrl}
                            alt="Received item image"
                            className="size-9 shrink-0 rounded"
                            placeholder={<PackageSearch className="size-3.5" aria-hidden />}
                          />
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                              {line.snapshotVariantLabel ?? "Default"}
                              {line.chips.map((chip) => (
                                <Badge
                                  key={chip}
                                  variant="secondary"
                                  className="text-xs"
                                >
                                  {chip}
                                </Badge>
                              ))}
                            </p>
                            <p className="font-mono text-xs text-muted-foreground">
                              {line.snapshotSku} · ordered {line.quantity} ·
                              confirmed {line.receivedQuantity}
                              {line.lostQuantity > 0 ? ` · lost ${line.lostQuantity}` : ""}
                              {line.draftReservedQuantity > 0 ? ` · in draft ${line.draftReservedQuantity}` : ""}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="space-y-1 text-xs font-medium text-muted-foreground">
                              Now
                              <Input
                                id={`qty-${line.id}`}
                                inputMode="numeric"
                                className="w-20 tabular-nums"
                                value={entries[line.id]?.quantity ?? ""}
                                onChange={(event) =>
                                  setEntry(line.id, {
                                    quantity: event.target.value.replace(
                                      /[^\d]/g,
                                      "",
                                    ),
                                  })
                                }
                                disabled={alreadyComplete}
                              />
                            </label>
                            {showCosts ? (
                              <label className="space-y-1 text-xs font-medium text-muted-foreground">
                                {line.lockedUnitCost ? "Unit cost (PO)" : "Unit cost"}
                                <Input
                                  id={`cost-${line.id}`}
                                  inputMode="decimal"
                                  className="w-24 tabular-nums"
                                  value={entries[line.id]?.cost ?? ""}
                                  readOnly={Boolean(line.lockedUnitCost)}
                                  aria-readonly={Boolean(line.lockedUnitCost) || undefined}
                                  onChange={(event) =>
                                    setEntry(line.id, {
                                      cost: event.target.value.replace(
                                        /[^\d.]/g,
                                        "",
                                      ),
                                    })
                                  }
                                />
                              </label>
                            ) : null}
                            <div className="flex flex-col items-end gap-1 pb-0.5">
                              <Badge
                                variant={
                                  row.remaining > 0 ? "secondary" : "success"
                                }
                              >
                                Remaining {Math.max(row.remaining, 0)}
                              </Badge>
                              {row.over > 0 ? (
                                <Badge variant="warning">{row.over} over</Badge>
                              ) : null}
                              {row.costError ? (
                                <span className="text-xs text-destructive">
                                  Like 1234.50
                                </span>
                              ) : null}
                              {showCosts && row.requested > 0 ? (
                                <span className="text-xs text-muted-foreground tabular-nums">
                                  {formatMoney(
                                    lineAmount(row.requested, row.cost || "0"),
                                  )}
                                </span>
                              ) : null}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </CardContent>
      </Card>

      <div id="stage-review" className="scroll-mt-32 space-y-4">
        {hasOver ? (
          <Alert variant="warning">
            <AlertTriangle className="size-4" />
            <AlertTitle>More than the receivable quantity</AlertTitle>
            <AlertDescription>
              <p>
                A receipt can only reserve what is still awaiting receipt. If the vendor shipped a surplus, record the
                rest as extra received on the purchase page.
              </p>
            </AlertDescription>
          </Alert>
        ) : null}

        {error ? (
          <Alert variant="destructive">
            <AlertTriangle className="size-4" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}

        <Alert>
          <ClipboardCheck className="size-4" />
          <AlertTitle>Saved as a draft awaiting confirmation</AlertTitle>
          <AlertDescription>
            Saving records the receipt only — stock stays where it is and received quantities do not change until you
            confirm the receipt on the purchase page.
          </AlertDescription>
        </Alert>

        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/20 px-4 py-3">
          <div className="text-sm">
            <p className="font-medium">
              {totalQuantity} {totalQuantity === 1 ? "unit" : "units"} arriving
            </p>
            {showCosts ? (
              <p className="text-xs text-muted-foreground">
                Goods value{" "}
                <span className="tabular-nums">{formatMoney(totalCost)}</span>
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => router.back()}
              disabled={pending}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              loading={pending}
              disabled={invalid || totalQuantity <= 0}
            >
              {pending ? null : <ClipboardCheck className="size-4" />}{" "}
              {pending ? "Saving…" : "Save draft receipt"}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
