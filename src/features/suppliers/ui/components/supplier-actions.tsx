'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { MoreHorizontal } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ConfirmDialog } from '@/components/shared/confirm-dialog';
import { deleteSupplierAction, toggleSupplierAction } from '@/features/suppliers/server/actions';
import { can } from '@/lib/auth/authorize';

export function SupplierRowActions({
  supplier,
}: {
  supplier: { id: string; name: string; isActive: boolean; purchaseCount: number };
}) {
  const router = useRouter();
  const [pending, setPending] = React.useState(false);
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const hasHistory = supplier.purchaseCount > 0;

  const toggle = async () => {
    setPending(true);
    const result = await toggleSupplierAction({ id: supplier.id, isActive: !supplier.isActive });
    setPending(false);
    if (result.ok) {
      toast.success(supplier.isActive ? 'Supplier archived.' : 'Supplier restored.');
      router.refresh();
      return;
    }
    toast.error(result.error);
  };

  const remove = async () => {
    setPending(true);
    const result = await deleteSupplierAction({ id: supplier.id });
    setPending(false);
    if (result.ok) {
      toast.success('Supplier deleted.');
      router.refresh();
      return;
    }
    toast.error(result.error);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={`Actions for ${supplier.name}`} disabled={pending} loading={pending}>
          {pending ? null : <MoreHorizontal className="size-4" />}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={toggle}>{supplier.isActive ? 'Archive' : 'Restore'}</DropdownMenuItem>
        <DropdownMenuSeparator />
        {/* History-bearing suppliers must be archived, never deleted. */}
        <DropdownMenuItem disabled={hasHistory} onSelect={() => setConfirmDelete(true)} className="text-destructive">
          {hasHistory ? 'Delete (has purchase history)' : 'Delete'}
        </DropdownMenuItem>
      </DropdownMenuContent>
      <ConfirmDialog
        open={confirmDelete}
        onOpenChange={setConfirmDelete}
        title={`Delete ${supplier.name}?`}
        description="This supplier has no purchase history, so it can be removed permanently."
        confirmLabel="Delete supplier"
        onConfirm={() => {
          void remove();
        }}
      />
    </DropdownMenu>
  );
}
