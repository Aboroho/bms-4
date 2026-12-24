'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { updateOrderNoteAction } from '@/features/orders/server/actions';

/**
 * Compact editor for exactly one of the order's two notes.
 *
 * Each note has exactly one stored value — the existing `internalNote` /
 * `courierNote` columns — and exactly one editor: this dialog, opened from its
 * own "Edit Internal Note" / "Edit Courier Note" menu action. Saving sends a
 * dedicated single-note command (`updateOrderNoteAction`): never the whole
 * order payload, and saving one note can never overwrite the other.
 */
export function OrderNoteEditor({
  orderId,
  orderCode,
  note,
  initialValue,
  version,
  open,
  onOpenChange,
}: {
  orderId: string;
  orderCode: string;
  note: 'internal' | 'courier';
  initialValue: string | null;
  /** The order's optimistic-lock version the edit is based on. */
  version: number;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [value, setValue] = React.useState(initialValue ?? '');
  const [saving, setSaving] = React.useState(false);
  const maxLength = note === 'internal' ? 1000 : 500;
  const title = note === 'internal' ? 'Edit internal note' : 'Edit courier note';

  React.useEffect(() => {
    if (open) setValue(initialValue ?? '');
  }, [open, initialValue]);

  const save = async () => {
    setSaving(true);
    try {
      const result = await updateOrderNoteAction({ orderId, note, value: value.trim() ? value.trim() : null, expectedVersion: version });
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success(note === 'internal' ? 'Internal note saved.' : 'Courier note saved.');
      onOpenChange(false);
      // The action revalidates the order routes; refresh the client tree so
      // the stored value (and the order version) re-render from the server.
      router.refresh();
    } finally {
      setSaving(false);
    }
  };

  return (
    <ResponsiveDialog
      open={open}
      onOpenChange={(next) => {
        if (saving) return;
        onOpenChange(next);
      }}
      title={title}
      description={note === 'internal'
        ? `Visible to staff only — never printed or sent anywhere (${orderCode}).`
        : `Handed to the courier with the parcel (${orderCode}).`}
      mobileDefaultHeight={0.5}
      mobilePresentation="dialog"
      maxWidth="sm:max-w-md"
      footer={
        <>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {saving ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            Save note
          </Button>
        </>
      }
    >
      <div className="space-y-1.5">
        <label htmlFor={`order-note-${note}`} className="text-xs font-medium text-muted-foreground">
          {note === 'internal' ? 'Internal note' : 'Courier note'}
        </label>
        <Textarea
          id={`order-note-${note}`}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          rows={4}
          maxLength={maxLength}
          autoFocus
          placeholder={note === 'internal' ? 'Anything staff should know about this order' : 'Delivery instructions for the courier'}
        />
        <p className="text-right text-xs tabular-nums text-muted-foreground">
          {value.length}/{maxLength}
        </p>
      </div>
    </ResponsiveDialog>
  );
}
