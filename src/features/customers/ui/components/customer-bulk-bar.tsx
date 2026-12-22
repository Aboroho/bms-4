'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Archive, Check, Loader2, PauseCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { bulkCustomerStatusAction } from '@/features/customers/server/actions';
import { cn } from '@/lib/utils';
import { can } from '@/lib/auth/authorize';

type BulkStatus = 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';

const LABELS: Record<BulkStatus, string> = {
  ACTIVE: 'Mark active',
  INACTIVE: 'Mark inactive',
  ARCHIVED: 'Archive',
};

/**
 * Multi-select status change for the customer list (spec 6.1).
 *
 * The checkboxes carry `form="customers-bulk"` so they submit with this bar's
 * form no matter where the server renders them, which keeps the table itself
 * server-rendered. Archiving and un-archiving are audited with a reason;
 * active/inactive is a lighter flag and needs none.
 */
export function CustomerBulkBar({ selectableIds, canEdit }: { selectableIds: string[]; canEdit: boolean }) {
  const router = useRouter();
  const [selected, setSelected] = React.useState<string[]>([]);
  const [pending, setPending] = React.useState<BulkStatus | null>(null);
  const [confirm, setConfirm] = React.useState<BulkStatus | null>(null);
  const [reason, setReason] = React.useState('');
  const [selectionMode, setSelectionMode] = React.useState(false);

  const idSignature = selectableIds.join('|');
  React.useEffect(() => {
    setSelected([]);
  }, [idSignature]);

  // Server-rendered checkboxes share this id so they belong to one logical
  // selection without making the table a client component.
  const formId = 'customers-bulk';
  React.useEffect(() => {
    const onChange = () => {
      const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`);
      setSelected(Array.from(boxes).filter((box) => box.checked).map((box) => box.value));
    };
    const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`);
    boxes.forEach((box) => box.addEventListener('change', onChange));
    return () => boxes.forEach((box) => box.removeEventListener('change', onChange));
  }, []);

  const allSelected = selectableIds.length > 0 && selected.length === selectableIds.length;
  const toggleAll = () => {
    const boxes = document.querySelectorAll<HTMLInputElement>(`input[data-bulk-form="${formId}"]`);
    boxes.forEach((box) => {
      box.checked = !allSelected;
    });
    setSelected(allSelected ? [] : selectableIds);
  };

  const submit = async (status: BulkStatus, why: string) => {
    setPending(status);
    const result = await bulkCustomerStatusAction({ ids: selected, status, reason: why.trim() || undefined });
    setPending(null);
    if (result.ok) {
      toast.success(`${result.data.updated} ${result.data.updated === 1 ? 'customer' : 'customers'} updated.`);
      setConfirm(null);
      setReason('');
      setSelected([]);
      router.refresh();
      return;
    }
    toast.error(result.error);
  };

  const choose = (status: BulkStatus) => {
    if (status === 'ARCHIVED') {
      setConfirm(status);
      return;
    }
    void submit(status, '');
  };

  if (!canEdit) return null;

  const count = selected.length;

  return (
    <div className="space-y-2">
      {/*
       * A permanent "select all / mark inactive / archive" toolbar above the list
       * pushed the first customer below the fold on every phone visit, for a task
       * most visits never use. Phones now open it from one button.
       */}
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="w-full justify-start gap-2 md:hidden"
        aria-expanded={selectionMode}
        onClick={() => setSelectionMode((value) => !value)}
      >
        <Check className="size-4" aria-hidden />
        {selectionMode ? 'Hide selection tools' : 'Select customers to update'}
      </Button>
      <div className={cn('flex-wrap items-center justify-between gap-2', selectionMode ? 'flex' : 'hidden md:flex')}>
      <div className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          id="customers-select-all"
          checked={allSelected}
          onChange={toggleAll}
          className="size-4 rounded border-input accent-primary"
          aria-label="Select every customer on this page"
        />
        <label htmlFor="customers-select-all" className="cursor-pointer select-none text-muted-foreground">
          {count === 0 ? 'Select all on this page' : `${count} selected`}
        </label>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="outline" disabled={count === 0 || pending !== null} onClick={() => choose('ACTIVE')}>
          {pending === 'ACTIVE' ? <Loader2 className="size-4 animate-spin" /> : <Check className="size-4" />} Mark active
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={count === 0 || pending !== null} onClick={() => choose('INACTIVE')}>
          {pending === 'INACTIVE' ? <Loader2 className="size-4 animate-spin" /> : <PauseCircle className="size-4" />} Mark inactive
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={count === 0 || pending !== null} onClick={() => choose('ARCHIVED')}>
          <Archive className="size-4" /> Archive
        </Button>
      </div>

      <span className="sr-only">{Object.values(LABELS).join(', ')}</span>
      {/* Remount hint for assistive tech when the selection resets. */}
      <input type="hidden" name="bulk-status-values" value={Object.keys(LABELS).join(',')} readOnly />
      </div>

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              Archive {count} {count === 1 ? 'customer' : 'customers'}?
            </DialogTitle>
            <DialogDescription>
              Archived profiles disappear from the default list and from the order phone-search. Orders and payments are untouched, and an
              administrator can restore any of them later.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-1">
            <label htmlFor="bulk-reason" className="text-xs font-medium text-muted-foreground">
              Reason (at least 5 characters, kept in the audit log)
            </label>
            <Input id="bulk-reason" value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why are these being archived?" />
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setConfirm(null)}>
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={reason.trim().length < 5 || pending !== null}
              onClick={() => submit('ARCHIVED', reason)}
            >
              {pending === 'ARCHIVED' ? <Loader2 className="size-4 animate-spin" /> : null} Archive {count === 1 ? 'customer' : 'customers'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
