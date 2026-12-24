'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { ArchiveRestore, BadgeCheck, Ban, MoreHorizontal, Trash2, XOctagon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { StoreDialog, type StoreRecord } from '@/features/admin/ui/components/store-dialog';
import { StorePermanentDeleteDialog } from '@/features/admin/ui/components/store-permanent-delete-dialog';
import {
  restoreStoreAction,
  setStoreActiveAction,
  softDeleteStoreAction,
} from '@/features/admin/server/actions';
import { allowedStoreActions, type StoreLifecycleState } from '@/features/admin/domain/store-lifecycle';

export type ManagedStoreRowView = StoreRecord & {
  isActive: boolean;
  state: StoreLifecycleState;
  deletedByName: string | null;
  userAssignmentCount: number;
};

/**
 * Row actions for the Store Management list, driven entirely by the store's
 * lifecycle state:
 *
 *   Active   → Edit · Deactivate
 *   Inactive → Edit · Activate · Move to Deleted
 *   Deleted  → Restore · Delete permanently (typed confirmation)
 *
 * The server enforces every transition again — hiding an action is a
 * convenience, never the authorization.
 */
export function StoreRowActions({ store }: { store: ManagedStoreRowView }) {
  const router = useRouter();
  const [confirm, setConfirm] = React.useState<null | 'deactivate' | 'activate' | 'soft-delete' | 'restore'>(null);
  const [permanentOpen, setPermanentOpen] = React.useState(false);
  const [pending, startTransition] = React.useTransition();
  const actions = allowedStoreActions(store.state);

  const run = (kind: 'deactivate' | 'activate' | 'soft-delete' | 'restore') => {
    startTransition(async () => {
      const result =
        kind === 'deactivate' ? await setStoreActiveAction({ storeId: store.id, isActive: false })
        : kind === 'activate' ? await setStoreActiveAction({ storeId: store.id, isActive: true })
        : kind === 'soft-delete' ? await softDeleteStoreAction({ storeId: store.id })
        : await restoreStoreAction({ storeId: store.id });
      if (result.ok) {
        toast.success(
          kind === 'deactivate' ? 'Store deactivated.'
          : kind === 'activate' ? 'Store activated.'
          : kind === 'soft-delete' ? 'Store moved to Deleted. All of its records were preserved.'
          : 'Store restored to Inactive. Activate it separately to make it operational.',
        );
        setConfirm(null);
        router.refresh();
      } else {
        toast.error(result.error);
        setConfirm(null);
      }
    });
  };

  return (
    <div className="flex items-center justify-end gap-1">
      {actions.includes('edit') ? <StoreDialog mode="edit" store={store} /> : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label={`More actions for ${store.name}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions.includes('deactivate') ? (
            <DropdownMenuItem onSelect={() => setConfirm('deactivate')}>
              <Ban className="size-4" /> Deactivate
            </DropdownMenuItem>
          ) : null}
          {actions.includes('activate') ? (
            <DropdownMenuItem onSelect={() => setConfirm('activate')}>
              <BadgeCheck className="size-4" /> Activate
            </DropdownMenuItem>
          ) : null}
          {actions.includes('soft-delete') ? (
            <DropdownMenuItem onSelect={() => setConfirm('soft-delete')} className="text-destructive focus:text-destructive">
              <Trash2 className="size-4" /> Move to Deleted
            </DropdownMenuItem>
          ) : null}
          {actions.includes('restore') ? (
            <DropdownMenuItem onSelect={() => setConfirm('restore')}>
              <ArchiveRestore className="size-4" /> Restore to Inactive
            </DropdownMenuItem>
          ) : null}
          {actions.includes('permanent-delete') ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setPermanentOpen(true)} className="text-destructive focus:text-destructive">
                <XOctagon className="size-4" /> Delete permanently
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirm === 'deactivate'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={`Deactivate ${store.name}?`}
        description="The store stops appearing in selectors and can no longer receive orders, purchases, stock or transfers. Its data and user assignments stay untouched, and it can be reactivated at any time."
        confirmLabel="Deactivate"
        loading={pending}
        onConfirm={() => run('deactivate')}
      />
      <ConfirmDialog
        open={confirm === 'activate'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={`Activate ${store.name}?`}
        description="The store becomes operational again: it appears in every permitted selector and can receive new transactions. Users assigned to it regain their store scope."
        confirmLabel="Activate"
        tone="default"
        loading={pending}
        onConfirm={() => run('activate')}
      />
      <ConfirmDialog
        open={confirm === 'soft-delete'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={`Move ${store.name} to Deleted?`}
        description="This is a soft deletion: the store and every order, purchase, stock record, assignment and history entry are preserved exactly as they are. The store disappears from every selector and operational page until it is restored."
        effects={
          <ul className="list-disc space-y-1 pl-4 text-muted-foreground">
            <li>{store.userAssignmentCount} user assignment(s) are kept but become inactive.</li>
            <li>Nothing is erased — restore returns the store to the Inactive view.</li>
          </ul>
        }
        confirmLabel="Move to Deleted"
        loading={pending}
        onConfirm={() => run('soft-delete')}
      />
      <ConfirmDialog
        open={confirm === 'restore'}
        onOpenChange={(open) => !open && setConfirm(null)}
        title={`Restore ${store.name}?`}
        description="The deletion marker is cleared and the store returns to the Inactive view. It does not become operational yet — activate it separately when it is ready."
        confirmLabel="Restore to Inactive"
        tone="default"
        loading={pending}
        onConfirm={() => run('restore')}
      />
      <StorePermanentDeleteDialog store={store} open={permanentOpen} onOpenChange={setPermanentOpen} />
    </div>
  );
}
