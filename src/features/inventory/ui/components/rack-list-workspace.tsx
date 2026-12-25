'use client';

import * as React from 'react';
import Link from 'next/link';
import { Boxes, ChevronDown, Loader2, MoreVertical, Pencil, Plus, Trash2, Warehouse } from 'lucide-react';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { generateIdempotencyKey } from '@/lib/utils';
import { mutateRackManagementAction, loadRackCardDetailsAction, loadVariantRackDetailsAction } from '@/features/inventory/server/rack.actions';
import type { RackManagementInput } from '@/features/inventory/schemas/rack.schema';
import type { RackSummaryRow, RackVariantSummary } from '@/features/inventory/application/queries/rack-queries';

type Mutation = (scope: string, payload: Record<string, unknown>, onDone?: () => void) => void;

/**
 * Rack list and variant list.
 *
 * Creation and renumbering happen in a modal; per-rack actions live behind a
 * three-dot menu; deletion uses a proper confirmation dialog instead of
 * `window.confirm`. The server still owns every rule — a rack number must be
 * unique in its store, and only an empty rack can be renumbered or deleted —
 * so the interface only reflects those rules, it never re-decides them.
 */
export function RackListWorkspace({
  storeId,
  view,
  rows,
  canManage,
  canView,
  listKey,
  searchQuery,
}: {
  storeId: string;
  view: 'racks' | 'variants';
  rows: RackSummaryRow[] | RackVariantSummary[];
  canManage: boolean;
  canView: boolean;
  /** Changes whenever the server list identity changes (store/view/search/page). */
  listKey?: string;
  /** Active rack-number search, so a created rack only appears if it matches. */
  searchQuery?: string;
}) {
  const [pending, startTransition] = React.useTransition();
  /*
   * Rack rows are held locally so create/renumber/delete patch the grid from
   * the mutation result instead of reloading the whole page. A new server
   * list (search, page, view or store change — signalled by listKey) resets
   * the local copy from props.
   */
  const [rackRows, setRackRows] = React.useState<RackSummaryRow[]>(() =>
    view === 'racks' ? (rows as RackSummaryRow[]) : [],
  );
  const [lastListKey, setLastListKey] = React.useState(listKey);
  if (listKey !== lastListKey) {
    setLastListKey(listKey);
    setRackRows(view === 'racks' ? (rows as RackSummaryRow[]) : []);
  }
  const keys = React.useRef(new Map<string, string>());
  const [createOpen, setCreateOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<RackSummaryRow | null>(null);
  const [deleting, setDeleting] = React.useState<RackSummaryRow | null>(null);

  const runMutation: Mutation = (scope, payload, onDone) => {
    const idempotencyKey = keys.current.get(scope) ?? generateIdempotencyKey();
    keys.current.set(scope, idempotencyKey);
    startTransition(async () => {
      const result = await mutateRackManagementAction({ ...payload, idempotencyKey } as RackManagementInput);
      if (result.ok) {
        keys.current.set(scope, generateIdempotencyKey());
        // Patch the grid from the server-confirmed result — no page reload.
        // The mutation payloads are the only writers, and the server returns
        // the rack's id/number/version for create and renumber.
        const data = result.data as { id: string; number?: number; version?: number };
        if (payload.operation === 'CREATE' && typeof data.number === 'number') {
          const matchesSearch = !searchQuery || String(data.number).includes(searchQuery);
          if (matchesSearch) {
            const created: RackSummaryRow = { id: data.id, number: data.number, version: data.version ?? 0, totalItems: 0, totalVariants: 0 };
            setRackRows((current) =>
              [...current.filter((rack) => rack.id !== created.id), created].sort(
                (a, b) => a.number - b.number || a.id.localeCompare(b.id),
              ),
            );
          }
        } else if (payload.operation === 'RENUMBER' && typeof data.number === 'number') {
          setRackRows((current) =>
            current
              .map((rack) => (rack.id === data.id ? { ...rack, number: data.number!, version: data.version ?? rack.version } : rack))
              .sort((a, b) => a.number - b.number || a.id.localeCompare(b.id)),
          );
        } else if (payload.operation === 'DELETE') {
          setRackRows((current) => current.filter((rack) => rack.id !== data.id));
        }
        toast.success('Rack saved.');
        onDone?.();
      } else {
        toast.error(result.error);
      }
    });
  };

  const racks = rackRows;

  return (
    <div className="space-y-4">
      {view === 'racks' && canManage ? (
        <div className="flex justify-end">
          <Button type="button" className="min-h-11" onClick={() => setCreateOpen(true)} disabled={pending}>
            <Plus className="size-4" /> Add rack
          </Button>
        </div>
      ) : null}

      {(view === 'racks' ? racks : (rows as RackVariantSummary[])).length === 0 ? (
        <Card>
          <EmptyState
            icon={view === 'racks' ? Warehouse : Boxes}
            title={view === 'racks' ? 'No racks yet' : 'No variants in racks'}
            description={view === 'racks' ? (canManage ? 'Add the first rack for this store.' : 'No racks are set up for this store yet.') : 'Try another SKU or product name.'}
          />
        </Card>
      ) : view === 'racks' ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {racks.map((rack) => (
            <RackCard
              key={rack.id}
              rack={rack}
              storeId={storeId}
              canManage={canManage}
              canView={canView}
              disabled={pending}
              onEdit={() => setEditing(rack)}
              onDelete={() => setDeleting(rack)}
            />
          ))}
        </div>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {(rows as RackVariantSummary[]).map((variant) => (
            <VariantCard key={variant.id} variant={variant} storeId={storeId} />
          ))}
        </div>
      )}

      {canManage ? (
        <>
          <RackNumberDialog
            open={createOpen}
            onOpenChange={setCreateOpen}
            title="Add rack"
            description="Choose a rack number for this store."
            label="Rack number"
            submitLabel="Add rack"
            initialValue=""
            pending={pending}
            onSubmit={(number) => runMutation(`create-${storeId}`, { operation: 'CREATE', storeId, number }, () => setCreateOpen(false))}
          />
          <RackNumberDialog
            open={editing !== null}
            onOpenChange={(open) => { if (!open) setEditing(null); }}
            title={editing ? `Renumber Rack ${editing.number}` : 'Renumber rack'}
            description="Only an empty rack can be renumbered."
            label="New rack number"
            submitLabel="Save number"
            initialValue={editing ? String(editing.number) : ''}
            pending={pending}
            onSubmit={(number) => {
              if (!editing) return;
              runMutation(
                `renumber-${editing.id}`,
                { operation: 'RENUMBER', rackId: editing.id, number, expectedVersion: editing.version },
                () => setEditing(null),
              );
            }}
          />
          <ConfirmDialog
            open={deleting !== null}
            onOpenChange={(open) => { if (!open) setDeleting(null); }}
            title={deleting ? `Delete Rack ${deleting.number}?` : 'Delete rack?'}
            description={deleting && deleting.totalItems > 0
              ? `Rack ${deleting.number} still holds ${deleting.totalItems} item(s). Only an empty rack can be deleted.`
              : 'This removes the rack permanently. Only an empty rack can be deleted.'}
            confirmLabel="Delete rack"
            cancelLabel="Keep rack"
            loading={pending}
            onConfirm={() => {
              if (!deleting) return;
              if (deleting.totalItems > 0) {
                toast.error(`Rack ${deleting.number} still holds stock. Move every item out first.`);
                setDeleting(null);
                return;
              }
              runMutation(
                `delete-${deleting.id}`,
                { operation: 'DELETE', rackId: deleting.id, expectedVersion: deleting.version },
                () => setDeleting(null),
              );
            }}
          />
        </>
      ) : null}
    </div>
  );
}

/** Shared by "Add rack" and "Renumber rack" — one field, one action. */
function RackNumberDialog({
  open,
  onOpenChange,
  title,
  description,
  label,
  submitLabel,
  initialValue,
  pending,
  onSubmit,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  label: string;
  submitLabel: string;
  initialValue: string;
  pending: boolean;
  onSubmit: (number: string) => void;
}) {
  const [value, setValue] = React.useState(initialValue);
  React.useEffect(() => {
    if (open) setValue(initialValue);
  }, [open, initialValue]);
  const valid = /^[1-9]\d*$/.test(value.trim());

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid) return;
    onSubmit(value.trim());
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      maxWidth="sm:max-w-md"
      mobileDefaultHeight={0.5}
      footer={(
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="outline" className="min-h-11" onClick={() => onOpenChange(false)} disabled={pending}>Cancel</Button>
          <Button type="submit" form="rack-number-form" className="min-h-11" disabled={pending || !valid}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null} {submitLabel}
          </Button>
        </div>
      )}
    >
      <form id="rack-number-form" onSubmit={submit} className="space-y-1.5">
        <Label htmlFor="rack-number-field">{label}</Label>
        <Input
          id="rack-number-field"
          type="text"
          inputMode="numeric"
          pattern="[1-9][0-9]*"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="e.g. 101"
          required
          autoFocus
          disabled={pending}
          className="min-h-11"
        />
        {!valid && value.trim() ? <p className="text-xs text-destructive">Enter a positive whole number.</p> : null}
      </form>
    </ResponsiveDialog>
  );
}

function RackCard({
  rack,
  storeId,
  canManage,
  canView,
  disabled,
  onEdit,
  onDelete,
}: {
  rack: RackSummaryRow;
  storeId: string;
  canManage: boolean;
  canView: boolean;
  disabled: boolean;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [details, setDetails] = React.useState<Awaited<ReturnType<typeof loadRackCardDetailsAction>> | null>(null);
  const [loading, setLoading] = React.useState(false);
  const occupied = rack.totalItems > 0;

  const toggleDetails = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    // Refetch on every open: rack work happens elsewhere too, and a
    // load-once cache would keep showing quantities that no longer exist.
    if (!event.currentTarget.open || loading) return;
    setLoading(true);
    void loadRackCardDetailsAction({ storeId, rackId: rack.id }).then((result) => {
      setDetails(result);
      setLoading(false);
      if (!result.ok) toast.error(result.error);
    });
  };

  return (
    <Card className="overflow-hidden">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-lg font-semibold"><Warehouse className="size-4 text-primary" /> Rack {rack.number}</h2>
            {canView ? (
              occupied ? (
                <p className="mt-1 text-sm">
                  <span className="font-semibold tabular-nums text-success">{rack.totalItems.toLocaleString()}</span>
                  <span className="text-muted-foreground"> item{rack.totalItems === 1 ? '' : 's'} · {rack.totalVariants.toLocaleString()} variant{rack.totalVariants === 1 ? '' : 's'}</span>
                </p>
              ) : <p className="mt-1 text-sm text-muted-foreground">Empty rack</p>
            ) : null}
          </div>
          {canManage ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="ghost" size="icon" className="size-10 shrink-0" aria-label={`Actions for Rack ${rack.number}`} disabled={disabled}>
                  <MoreVertical className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={onEdit} disabled={occupied}>
                  <Pencil className="size-4" /> Edit
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={onDelete} disabled={occupied} className="text-destructive focus:text-destructive">
                  <Trash2 className="size-4" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
        {canManage && occupied ? <p className="text-xs text-muted-foreground">Empty this rack to edit or delete it.</p> : null}
        {canView ? (
          <details className="group border-t pt-2" onToggle={toggleDetails}>
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-1 text-sm font-medium hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
              <span>View variants in this rack</span>
              {loading ? <Loader2 className="size-4 animate-spin" /> : <ChevronDown className="size-4 transition-transform group-open:rotate-180" />}
            </summary>
            <div className="space-y-2 pb-1 pt-2">
              {details?.ok ? details.data.items.length ? details.data.items.map((item) => (
                <div key={item.stockItemId} className="flex items-center gap-2 rounded-lg border p-2">
                  {item.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={item.imageUrl} alt="" className="size-11 shrink-0 rounded-md border object-cover" loading="lazy" />
                  ) : <span className="flex size-11 shrink-0 items-center justify-center rounded-md border bg-muted"><Boxes className="size-4 text-muted-foreground" /></span>}
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{item.sku}</p>
                    <p className="truncate text-xs text-muted-foreground">{item.title}{item.variantLabel ? ` · ${item.variantLabel}` : ''}</p>
                  </div>
                  <span className="shrink-0 text-sm font-semibold tabular-nums text-success">× {item.quantity}</span>
                  <Button asChild size="sm" variant="outline" className="min-h-10 shrink-0 px-2">
                    <Link href={`/products/${item.productId}`}>View product</Link>
                  </Button>
                </div>
              )) : <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">This rack is empty.</p> : null}
              {details && !details.ok ? <p className="text-sm text-destructive">Could not load rack items.</p> : null}
            </div>
          </details>
        ) : null}
      </CardContent>
    </Card>
  );
}

function VariantCard({ variant, storeId }: { variant: RackVariantSummary; storeId: string }) {
  const [details, setDetails] = React.useState<Awaited<ReturnType<typeof loadVariantRackDetailsAction>> | null>(null);
  const [loading, setLoading] = React.useState(false);

  const toggleDetails = (event: React.SyntheticEvent<HTMLDetailsElement>) => {
    // Refetch on every open: rack work happens elsewhere too, and a
    // load-once cache would keep showing quantities that no longer exist.
    if (!event.currentTarget.open || loading) return;
    setLoading(true);
    void loadVariantRackDetailsAction({ storeId, stockItemId: variant.id }).then((result) => {
      setDetails(result);
      setLoading(false);
      if (!result.ok) toast.error(result.error);
    });
  };

  return (
    <Card className="overflow-hidden">
      <CardContent className="space-y-3 p-4">
        <div className="flex items-start gap-3">
          {variant.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={variant.imageUrl} alt="" className="size-14 shrink-0 rounded-lg border object-cover" loading="lazy" />
          ) : <span className="flex size-14 shrink-0 items-center justify-center rounded-lg border bg-muted"><Boxes className="size-5 text-muted-foreground" /></span>}
          <div className="min-w-0 flex-1">
            <p className="truncate font-mono text-sm font-semibold">{variant.sku}</p>
            <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">{variant.title}{variant.variantLabel ? ` · ${variant.variantLabel}` : ''}</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">On hand <span className="ml-1 font-semibold tabular-nums text-success">{variant.onHand}</span></Badge>
          <Badge variant="secondary">{variant.rackCount} {variant.rackCount === 1 ? 'rack' : 'racks'}</Badge>
          {variant.pendingIn > 0 ? <Badge className="border-warning/40 bg-warning/10 text-warning-foreground">Rack-in pending <span className="ml-1 tabular-nums">{variant.pendingIn}</span></Badge> : null}
          {variant.pendingOut > 0 ? <Badge className="border-warning/40 bg-warning/10 text-warning-foreground">Rack-out pending <span className="ml-1 tabular-nums">{variant.pendingOut}</span></Badge> : null}
        </div>
        <details className="group border-t pt-2" onToggle={toggleDetails}>
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 rounded-md px-1 text-sm font-medium hover:bg-accent/50 [&::-webkit-details-marker]:hidden">
            <span>Show rack quantities</span>
            {loading ? <Loader2 className="size-4 animate-spin" /> : <ChevronDown className="size-4 transition-transform group-open:rotate-180" />}
          </summary>
          <div className="space-y-2 pb-1 pt-2">
            {details?.ok ? details.data.racks.length ? details.data.racks.map((rack) => (
              <div key={rack.id} className="flex min-h-11 items-center justify-between rounded-lg border px-3 py-2 text-sm">
                <span>Rack {rack.number}</span>
                <span className="font-semibold tabular-nums text-success">{rack.quantity}</span>
              </div>
            )) : <p className="rounded-lg border border-dashed p-3 text-sm text-muted-foreground">No stock is assigned to a rack yet.</p> : null}
            {details && !details.ok ? <p className="text-sm text-destructive">Could not load rack quantities.</p> : null}
          </div>
        </details>
      </CardContent>
    </Card>
  );
}
