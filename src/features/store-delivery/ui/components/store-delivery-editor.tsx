'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ChevronDown, ChevronUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { EmptyState } from '@/components/ui/empty-state';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { FormField } from '@/components/shared/form-field';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { DISTRICTS } from '@/lib/geo/bd-locations';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { ActionResult } from '@/lib/errors';
import {
  createStoreDeliveryGroupAction,
  deleteStoreDeliveryGroupAction,
  moveStoreDeliveryGroupAction,
  previewStoreDeliveryRatesAction,
  saveStoreDeliveryDefaultAction,
  updateStoreDeliveryGroupAction,
} from '@/features/store-delivery/server/actions';

export type DeliveryGroupView = {
  id: string;
  name: string;
  priority: number;
  deliveryCharge: string;
  districts: string[];
  districtCount: number;
};

export type StoreDeliveryEditorView = {
  storeId: string;
  storeName: string;
  storeCode: string;
  storeType: 'STORE' | 'WAREHOUSE';
  isActive: boolean;
  defaultDeliveryCharge: string;
  groups: DeliveryGroupView[];
  ecommerceSites: Array<{ id: string; name: string; slug: string }>;
};

type PreviewState = {
  storeId: string;
  defaultDeliveryCharge: string;
  rates: Array<{
    district: string;
    deliveryCharge: string;
    source: 'GROUP' | 'DEFAULT';
    groupName: string | null;
    groupPriority: number | null;
  }>;
};

type GroupDraft = {
  id: string | null;
  name: string;
  priority: string;
  deliveryCharge: string;
  districts: string[];
};

const emptyDraft = (nextPriority: number): GroupDraft => ({ id: null, name: '', priority: String(nextPriority), deliveryCharge: '', districts: [] });

function failureMessage(result: { error: string; fieldErrors?: Record<string, string[]> }) {
  const first = result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] : undefined;
  return first ?? result.error;
}

/**
 * Store delivery charges: one default rate plus named district groups.
 *
 * The list is ordered by priority (highest first) and reordering is done with
 * buttons — never drag — so it works with a keyboard, a screen reader and a
 * phone. Every write goes through a server action that re-validates the store,
 * the districts and the amount.
 */
export function StoreDeliveryEditor({ settings }: { settings: StoreDeliveryEditorView }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [defaultCharge, setDefaultCharge] = React.useState(settings.defaultDeliveryCharge);
  const [defaultErrors, setDefaultErrors] = React.useState<Record<string, string[]>>({});
  const [draft, setDraft] = React.useState<GroupDraft | null>(null);
  const [draftErrors, setDraftErrors] = React.useState<Record<string, string[]>>({});
  const [expanded, setExpanded] = React.useState<Record<string, boolean>>({});
  const [deleting, setDeleting] = React.useState<DeliveryGroupView | null>(null);
  const [preview, setPreview] = React.useState<PreviewState | null>(null);

  const groups = React.useMemo(
    () => [...settings.groups].sort((a, b) => b.priority - a.priority || a.name.localeCompare(b.name)),
    [settings.groups],
  );

  const run = (action: () => Promise<ActionResult<unknown>>, onSuccess: () => void) => {
    startTransition(async () => {
      const result = await action();
      if (!result.ok) {
        toast.error(failureMessage(result));
        return;
      }
      onSuccess();
      router.refresh();
    });
  };

  const saveDefault = () => {
    setDefaultErrors({});
    startTransition(async () => {
      const result = await saveStoreDeliveryDefaultAction({ storeId: settings.storeId, defaultDeliveryCharge: defaultCharge });
      if (!result.ok) {
        setDefaultErrors(result.fieldErrors ?? {});
        toast.error(failureMessage(result));
        return;
      }
      toast.success('Default delivery charge saved.');
      router.refresh();
    });
  };

  const openCreate = () => {
    setDraftErrors({});
    setDraft(emptyDraft(groups.length === 0 ? 100 : Math.max(...groups.map((group) => group.priority)) + 10));
  };

  const openEdit = (group: DeliveryGroupView) => {
    setDraftErrors({});
    setDraft({
      id: group.id,
      name: group.name,
      priority: String(group.priority),
      deliveryCharge: group.deliveryCharge,
      districts: [...group.districts],
    });
  };

  const saveGroup = () => {
    if (!draft) return;
    setDraftErrors({});
    const payload = {
      name: draft.name,
      priority: draft.priority,
      deliveryCharge: draft.deliveryCharge,
      districts: draft.districts,
    };
    startTransition(async () => {
      const result = draft.id
        ? await updateStoreDeliveryGroupAction({ groupId: draft.id, ...payload })
        : await createStoreDeliveryGroupAction({ storeId: settings.storeId, ...payload });
      if (!result.ok) {
        setDraftErrors(result.fieldErrors ?? {});
        toast.error(failureMessage(result));
        return;
      }
      toast.success(draft.id ? 'Delivery group updated.' : 'Delivery group added.');
      setDraft(null);
      router.refresh();
    });
  };

  const move = (group: DeliveryGroupView, direction: 'up' | 'down') => {
    run(() => moveStoreDeliveryGroupAction({ groupId: group.id, direction }), () => toast.success('Priority updated.'));
  };

  const remove = () => {
    if (!deleting) return;
    const group = deleting;
    setDeleting(null);
    run(() => deleteStoreDeliveryGroupAction({ groupId: group.id }), () => toast.success(`“${group.name}” deleted. Its districts now use the default charge.`));
  };

  const previewRates = () => {
    startTransition(async () => {
      const result = await previewStoreDeliveryRatesAction({ storeId: settings.storeId });
      if (!result.ok) {
        toast.error(failureMessage(result));
        return;
      }
      setPreview(result.data as PreviewState);
    });
  };

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="text-base">Default delivery charge</CardTitle>
              <CardDescription>Used for every district that no group below covers, and by every storefront connected to this store.</CardDescription>
            </div>
            <Badge variant={settings.isActive ? 'secondary' : 'outline'}>{settings.isActive ? 'Active store' : 'Inactive store'}</Badge>
          </div>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3 sm:flex-row sm:items-end"
            onSubmit={(event) => {
              event.preventDefault();
              saveDefault();
            }}
          >
            <FormField id="store-default-delivery-charge" label="Default charge (BDT)" className="sm:max-w-xs" error={defaultErrors.defaultDeliveryCharge}>
              <Input
                id="store-default-delivery-charge"
                inputMode="decimal"
                value={defaultCharge}
                onChange={(event) => setDefaultCharge(event.target.value)}
                aria-describedby="store-default-delivery-charge-hint"
              />
            </FormField>
            <Button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save default'}</Button>
          </form>
          <p id="store-default-delivery-charge-hint" className="mt-2 text-xs text-muted-foreground">
            Historical orders keep the amount they were saved with; this only changes future quotes and orders.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="space-y-1">
              <CardTitle className="text-base">District groups</CardTitle>
              <CardDescription>
                A district belongs to exactly one group. When more than one group could apply, the highest priority wins; unmatched districts use the default charge.
              </CardDescription>
            </div>
            <div className="flex gap-2">
              <Button type="button" variant="outline" onClick={previewRates} disabled={pending}>Preview rates</Button>
              <Button type="button" onClick={openCreate}><Plus className="mr-1 size-4" />Add group</Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3">
          {groups.length === 0 ? (
            <EmptyState title="No district groups" description="Every district currently uses the default charge. Add a group to price a region differently." />
          ) : (
            <ul className="space-y-2">
              {groups.map((group, index) => {
                const open = expanded[group.id] ?? false;
                return (
                  <li key={group.id} className="rounded-lg border">
                    <div className="flex flex-col gap-2 p-3 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{group.name}</span>
                          <Badge variant="outline">Priority {group.priority}</Badge>
                          <span className="text-sm tabular-nums text-muted-foreground">{formatMoney(group.deliveryCharge)}</span>
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {group.districtCount} district{group.districtCount === 1 ? '' : 's'}
                          {open ? `: ${group.districts.join(', ')}` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          aria-expanded={open}
                          onClick={() => setExpanded((current) => ({ ...current, [group.id]: !open }))}
                        >
                          {open ? <ChevronUp className="mr-1 size-4" /> : <ChevronDown className="mr-1 size-4" />}
                          {open ? 'Hide districts' : 'Show districts'}
                        </Button>
                        <Button type="button" size="sm" variant="ghost" aria-label={`Raise priority of ${group.name}`} disabled={pending || index === 0} onClick={() => move(group, 'up')}>
                          <ChevronUp className="size-4" />
                        </Button>
                        <Button type="button" size="sm" variant="ghost" aria-label={`Lower priority of ${group.name}`} disabled={pending || index === groups.length - 1} onClick={() => move(group, 'down')}>
                          <ChevronDown className="size-4" />
                        </Button>
                        <Button type="button" size="sm" variant="ghost" onClick={() => openEdit(group)}><Pencil className="mr-1 size-4" />Edit</Button>
                        <Button type="button" size="sm" variant="ghost" className="text-destructive" onClick={() => setDeleting(group)}><Trash2 className="mr-1 size-4" />Delete</Button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </CardContent>
      </Card>

      {preview ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Effective rates</CardTitle>
            <CardDescription>
              Every Bangladesh district at this store&rsquo;s saved rates. Default charge {formatMoney(preview.defaultDeliveryCharge)}. Checkout recalculates from the saved configuration.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="max-h-96 overflow-auto rounded-lg border">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-muted">
                  <tr><th className="p-2 font-medium">District</th><th className="p-2 font-medium">Charge</th><th className="p-2 font-medium">Applied rule</th></tr>
                </thead>
                <tbody>
                  {preview.rates.map((rate) => (
                    <tr key={rate.district} className="border-t">
                      <td className="p-2">{rate.district}</td>
                      <td className="p-2 tabular-nums">{formatMoney(rate.deliveryCharge)}</td>
                      <td className="p-2">{rate.source === 'GROUP' ? `${rate.groupName} (priority ${rate.groupPriority})` : 'Default charge'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      ) : null}

      {settings.ecommerceSites.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Storefronts using these rates</CardTitle>
            <CardDescription>A storefront always inherits the store selected as its order store.</CardDescription>
          </CardHeader>
          <CardContent>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {settings.ecommerceSites.map((site) => (
                <li key={site.id}><Link href={`/ecommerce/${site.id}/config`} className="text-primary hover:underline">{site.name}</Link></li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}

      <ResponsiveDialog
        open={draft !== null}
        onOpenChange={(open) => { if (!open) setDraft(null); }}
        title={draft?.id ? 'Edit delivery group' : 'Add delivery group'}
        description="A group prices one or more districts differently from the store default."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setDraft(null)} disabled={pending}>Cancel</Button>
            <Button type="button" onClick={saveGroup} disabled={pending}>{pending ? 'Saving…' : 'Save group'}</Button>
          </>
        }
        mobileDefaultHeight={0.85}
      >
        {draft ? (
          <div className="space-y-4">
            <FormField id="delivery-group-name" label="Group name" required error={draftErrors.name}>
              <Input id="delivery-group-name" value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} placeholder="Dhaka metro" />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField id="delivery-group-charge" label="Charge (BDT)" required error={draftErrors.deliveryCharge}>
                <Input id="delivery-group-charge" inputMode="decimal" value={draft.deliveryCharge} onChange={(event) => setDraft({ ...draft, deliveryCharge: event.target.value })} placeholder="60.00" />
              </FormField>
              <FormField id="delivery-group-priority" label="Priority" required hint="Higher numbers are checked first. Must be unique per store." error={draftErrors.priority}>
                <Input id="delivery-group-priority" inputMode="numeric" value={draft.priority} onChange={(event) => setDraft({ ...draft, priority: event.target.value })} />
              </FormField>
            </div>
            <DistrictPicker
              selected={draft.districts}
              onChange={(districts) => setDraft({ ...draft, districts })}
              error={draftErrors.districts}
            />
          </div>
        ) : null}
      </ResponsiveDialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => { if (!open) setDeleting(null); }}
        title={deleting ? `Delete “${deleting.name}”?` : 'Delete group'}
        description="The group is removed from this store. Historical orders keep the delivery charge they were saved with."
        effects={deleting ? [`${deleting.districtCount} district${deleting.districtCount === 1 ? '' : 's'} will fall back to the default charge of ${formatMoney(settings.defaultDeliveryCharge)}.`] : undefined}
        confirmLabel="Delete group"
        loading={pending}
        onConfirm={remove}
      />
    </div>
  );
}

/** Searchable, keyboard-friendly district assignment. */
function DistrictPicker({
  selected,
  onChange,
  error,
}: {
  selected: string[];
  onChange: (districts: string[]) => void;
  error?: string[];
}) {
  const [query, setQuery] = React.useState('');
  const selectedSet = React.useMemo(() => new Set(selected), [selected]);
  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return DISTRICTS;
    return DISTRICTS.filter((district) => district.en.toLowerCase().includes(needle) || district.bn.includes(query.trim()));
  }, [query]);

  const toggle = (district: string) => {
    onChange(selectedSet.has(district) ? selected.filter((entry) => entry !== district) : [...selected, district]);
  };

  return (
    <div className="space-y-2" data-field="delivery-group-districts" data-invalid={error ? 'true' : undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">Districts</span>
        <span className="text-xs text-muted-foreground">{selected.length} selected</span>
      </div>
      <Input
        aria-label="Search districts"
        placeholder="Search districts"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className={cn('max-h-64 overflow-auto rounded-lg border p-2', error ? 'border-destructive' : undefined)}>
        {filtered.length === 0 ? (
          <p className="p-2 text-sm text-muted-foreground">No district matches “{query}”.</p>
        ) : (
          <ul className="grid gap-1 sm:grid-cols-2">
            {filtered.map((district) => {
              const checked = selectedSet.has(district.en);
              return (
                <li key={district.en}>
                  <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-muted">
                    <Checkbox checked={checked} onCheckedChange={() => toggle(district.en)} />
                    <span>{district.en}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {error ? <p className="text-sm text-destructive">{error[0]}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" onClick={() => onChange([...new Set([...selected, ...filtered.map((district) => district.en)])])} disabled={filtered.length === 0}>
          Select all shown
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={() => onChange([])} disabled={selected.length === 0}>Clear</Button>
      </div>
    </div>
  );
}
