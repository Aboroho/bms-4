'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Hash } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { changeOrderCodeAction } from '@/features/orders/server/actions';

/**
 * "Change code" on the order detail page. Visibility is decided by the
 * server page (the dedicated `orders.change_code` permission in the order's
 * own store, pre-dispatch only); the rename itself is reauthorized and
 * revalidated by the server command — this dialog only collects the new
 * code and the optimistic-lock version the page was rendered with.
 */
export function ChangeOrderCodeButton({
  orderId,
  code,
  version,
}: {
  orderId: string;
  code: string;
  version: number;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [newCode, setNewCode] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  const trimmed = newCode.trim();
  const formatOk = trimmed.length >= 3 && trimmed.length <= 30 && /^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/.test(trimmed);
  const unchanged = trimmed === code;
  const canSubmit = formatOk && !unchanged && !saving;

  const openDialog = () => {
    setNewCode('');
    setError(null);
    setOpen(true);
  };

  const submit = async () => {
    if (!canSubmit) return;
    setSaving(true);
    setError(null);
    try {
      const response = await changeOrderCodeAction({ orderId, newCode: trimmed, expectedVersion: version });
      if (!response.ok) {
        setError(response.error);
        return;
      }
      toast.success(`Order code changed to ${response.data.code}.`);
      setOpen(false);
      router.refresh();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'The order code could not be changed.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="h-8 shrink-0 gap-1.5 px-2.5 text-xs"
        onClick={openDialog}
        aria-haspopup="dialog"
      >
        <Hash className="size-3.5" aria-hidden />
        Change code
      </Button>

      <ResponsiveDialog
        open={open}
        onOpenChange={(next) => {
          if (saving) return;
          setOpen(next);
        }}
        mobilePresentation="dialog"
        mobileDefaultHeight={0.55}
        title="Change order code"
        description="Give this order a new code. Already-booked courier parcels keep their original booking reference."
        maxWidth="max-w-md"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={saving}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void submit()} loading={saving} disabled={!canSubmit}>
              Change code
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="change-order-code-current">Current code</Label>
            <Input id="change-order-code-current" value={code} readOnly className="font-mono" aria-readonly="true" />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="change-order-code-new">New code</Label>
            <Input
              id="change-order-code-new"
              value={newCode}
              onChange={(event) => {
                setNewCode(event.target.value);
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  void submit();
                }
              }}
              placeholder="e.g. ORD-000120"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              aria-invalid={error ? 'true' : undefined}
              aria-describedby={error ? 'change-order-code-error' : 'change-order-code-hint'}
            />
            <p id="change-order-code-hint" className="text-xs text-muted-foreground">
              3–30 characters: letters, digits, “-” and “_”.
            </p>
          </div>
          {unchanged && trimmed.length > 0 ? (
            <p className="text-xs text-muted-foreground">That is already this order&rsquo;s code.</p>
          ) : null}
          {error ? (
            <p id="change-order-code-error" role="alert" className="text-sm font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Renaming does not change any courier parcel already booked for this order — reconciliation keeps using the original reference. New bookings will use the new code.
          </p>
        </div>
      </ResponsiveDialog>
    </>
  );
}
