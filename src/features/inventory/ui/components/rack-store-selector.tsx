'use client';

import * as React from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { Store as StoreIcon } from 'lucide-react';
import { toast } from 'sonner';
import { setRackStorePreferenceAction } from '@/features/inventory/server/rack.actions';

export type RackStoreChoice = { id: string; name: string; code: string; isActive: boolean };

export function RackStoreSelector({
  stores,
  storeId,
  hasUnsavedChanges = false,
}: {
  stores: RackStoreChoice[];
  storeId: string;
  hasUnsavedChanges?: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [selected, setSelected] = React.useState(storeId);
  const [pending, startTransition] = React.useTransition();

  React.useEffect(() => setSelected(storeId), [storeId]);

  const changeStore = (nextStoreId: string) => {
    if (!nextStoreId || nextStoreId === storeId) return;
    if (hasUnsavedChanges && !window.confirm('You have unsaved rack transfers. Leave this page and discard them?')) {
      setSelected(storeId);
      return;
    }
    setSelected(nextStoreId);
    startTransition(async () => {
      const result = await setRackStorePreferenceAction({ storeId: nextStoreId });
      if (!result.ok) {
        setSelected(storeId);
        toast.error(result.error ?? 'Could not remember this store.');
        return;
      }
      const params = new URLSearchParams(window.location.search);
      params.set('store', nextStoreId);
      params.delete('page');
      params.delete('rackA');
      params.delete('rackB');
      router.push(`${pathname}?${params.toString()}`);
    });
  };

  return (
    <label className="flex w-full min-w-0 items-center gap-2 rounded-xl border bg-card px-3 py-2 sm:w-auto sm:min-w-64">
      <StoreIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <span className="min-w-0 flex-1">
        <span className="block text-[11px] font-medium text-muted-foreground">Selected store</span>
        <select
          aria-label="Rack store"
          value={selected}
          onChange={(event) => changeStore(event.target.value)}
          disabled={pending || stores.length === 0}
          className="min-h-8 w-full bg-transparent text-sm font-medium outline-none disabled:opacity-60"
        >
          {stores.length === 0 ? <option value="">No accessible stores</option> : null}
          {stores.map((store) => <option key={store.id} value={store.id}>{store.name} · {store.code}</option>)}
        </select>
      </span>
      {pending ? <span className="text-xs text-muted-foreground" aria-live="polite">Saving…</span> : null}
    </label>
  );
}
