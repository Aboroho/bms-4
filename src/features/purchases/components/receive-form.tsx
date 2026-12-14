"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  PackageCheck,
  PackageSearch,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { FormStages, type FormStage } from "@/components/shared/form-stages";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { receivePurchaseAction } from "@/features/purchases/actions";
import { lineAmount, formatMoney, sum } from "@/lib/money";

type ReceivableLine = {
  id: string;
  /** Groups the line under its base product, like the purchase itself. */
  productId: string;
  snapshotSku: string;
  snapshotTitle: string;
  snapshotVariantLabel: string | null;
  imageUrl: string | null;
  chips: string[];
  quantity: number;
  receivedQuantity: number;
  plannedUnitCost: string | null;
};

type ReceivableProduct = {
  productId: string;
  title: string;
  imageUrl: string | null;
  lines: ReceivableLine[];
};

/**
 * Full-page receiving workspace (spec 5.5).
 *
 * A purchase can arrive in several shipments, so this page is built to be
 * revisited: each line shows ordered / already received / remaining, defaults
 * the quantity to the remainder, and lets staff record what actually arrived
 * plus what it actually cost. A receipt can never exceed what is still pending:
 * the policy has no over-receipt, because ordered quantity is the contract. Nothing is
 * written until the whole form is submitted, so a half-filled page is safe to
 * abandon.
 */
export function ReceiveForm({
  purchaseId,
  purchaseCode,
  supplierName,
  lines,
  stores,
  defaultStoreId,
  showCosts,
  receivedAtDefault,
}: {
  purchaseId: string;
  purchaseCode: string;
  supplierName: string;
  lines: ReceivableLine[];
  /** Stores this user may receive into. The first is selected by default. */
  stores: Array<{ id: string; name: string }>;
  defaultStoreId: string | null;
  showCosts: boolean;
  receivedAtDefault: string;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [note, setNote] = React.useState("");
  const [receivedAt, setReceivedAt] = React.useState(receivedAtDefault);
  const [storeId, setStoreId] = React.useState(defaultStoreId ?? stores[0]?.id ?? "");
  const [error, setError] = React.useState<string | null>(null);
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
        imageUrl: line.imageUrl,
        lines: [line],
      });
    }
    return [...map.values()];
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
          quantity: String(Math.max(line.quantity - line.receivedQuantity, 0)),
          cost: line.plannedUnitCost ?? "",
        },
      ]),
    ),
  );

  const rows = lines.map((line) => {
    const entry = entries[line.id] ?? { quantity: "0", cost: "" };
    const requested = Number(entry.quantity) || 0;
    const remaining = line.quantity - line.receivedQuantity;
    return {
      ...line,
      remaining,
      requested,
      over: Math.max(0, requested - remaining),
      cost: entry.cost,
      costError:
        showCosts && entry.cost !== "" && !/^\d+(\.\d{1,2})?$/.test(entry.cost),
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
            quantity: String(
              Math.max(line.quantity - line.receivedQuantity, 0),
            ),
          },
        ]),
      ),
    );

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (totalQuantity <= 0) {
      setError("Enter at least one received quantity.");
      return;
    }
    if (hasOver) {
      setError("A receipt cannot exceed the quantity still pending. Reduce the quantity, or close the purchase and raise a new one.");
      return;
    }
    if (!storeId) {
      setError("Choose the store the goods are arriving at.");
      return;
    }
    if (showCosts && rows.some((row) => row.requested > 0 && row.cost === "")) {
      setError(
        "Enter the actual unit cost for every line you are receiving. Costs set the stock value.",
      );
      return;
    }

    startTransition(async () => {
      const result = await receivePurchaseAction({
        purchaseId,
        storeId,
        receivedAt: receivedAt || null,
        note: note.trim() || null,
        idempotencyKey: `receive-${purchaseId}-${Date.now()}`,
        lines: rows
          .filter((row) => row.requested > 0)
          .map((row) => ({
            purchaseLineId: row.id,
            quantity: row.requested,
            actualUnitCost: row.cost || row.plannedUnitCost || null,
          })),
      });
      if (result.ok) {
        toast.success(
          `Goods received against ${purchaseCode}. They are now On hand at the store.`,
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
      hint: "Confirm & receive",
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
              placeholder={`e.g. invoice from ${supplierName}`}
            />
          </div>
        </CardContent>
      </Card>

      <Card id="stage-quantity" className="scroll-mt-32">
        <CardHeader className="flex-row items-center justify-between">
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
              (total, line) =>
                total + Math.max(line.quantity - line.receivedQuantity, 0),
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
                          {line.imageUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={line.imageUrl}
                              alt=""
                              className="size-9 shrink-0 rounded border object-cover"
                            />
                          ) : (
                            <span className="flex size-9 shrink-0 items-center justify-center rounded border bg-muted text-muted-foreground">
                              <PackageSearch className="size-3.5" aria-hidden />
                            </span>
                          )}
                          <div className="min-w-0 flex-1">
                            <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                              {line.snapshotVariantLabel ?? "Default"}
                              {line.chips.map((chip) => (
                                <Badge
                                  key={chip}
                                  variant="secondary"
                                  className="text-[10px]"
                                >
                                  {chip}
                                </Badge>
                              ))}
                            </p>
                            <p className="font-mono text-[11px] text-muted-foreground">
                              {line.snapshotSku} · ordered {line.quantity} ·
                              already {line.receivedQuantity}
                            </p>
                          </div>
                          <div className="flex flex-wrap items-end gap-2">
                            <label className="space-y-1 text-[11px] font-medium text-muted-foreground">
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
                              <label className="space-y-1 text-[11px] font-medium text-muted-foreground">
                                Unit cost
                                <Input
                                  id={`cost-${line.id}`}
                                  inputMode="decimal"
                                  className="w-24 tabular-nums"
                                  value={entries[line.id]?.cost ?? ""}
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
                                <span className="text-[11px] text-destructive">
                                  Like 1234.50
                                </span>
                              ) : null}
                              {showCosts && row.requested > 0 ? (
                                <span className="text-[11px] text-muted-foreground tabular-nums">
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
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base">Receiving store</CardTitle>
          </CardHeader>
          <CardContent>
            <label htmlFor="receive-store" className="sr-only">
              Store
            </label>
            <select
              id="receive-store"
              value={storeId}
              onChange={(event) => setStoreId(event.target.value)}
              className="w-full rounded-md border bg-background px-3 py-2 text-sm"
            >
              {stores.map((store) => (
                <option key={store.id} value={store.id}>
                  {store.name}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-xs text-muted-foreground">
              Goods land On hand at this store. The ledger records the movement from In air, business-wide.
            </p>
          </CardContent>
        </Card>

        {hasOver ? (
          <Alert variant="warning">
            <AlertTriangle className="size-4" />
            <AlertTitle>More than was ordered</AlertTitle>
            <AlertDescription>
              <p>
                A receipt cannot exceed what is still pending on a line. Reduce the
                quantity, or close the purchase and raise a new one for the extra goods.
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
              {pending ? null : <PackageCheck className="size-4" />}{" "}
              {pending ? "Receiving…" : "Receive goods"}
            </Button>
          </div>
        </div>
      </div>
    </form>
  );
}
