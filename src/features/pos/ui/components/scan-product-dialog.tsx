'use client';

import * as React from 'react';
import { Barcode, CheckCircle2, Loader2, ScanBarcode, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { scanBarcodeAction, type ScannedVariantResult } from '@/features/pos/server/actions';

type AddResult = { ok: true; message: string; tone?: 'success' | 'warning' } | { ok: false; message: string };

type Feedback = { tone: 'success' | 'warning' | 'error'; message: string; sku?: string } | null;

export function ScanProductDialog({
  open,
  onOpenChange,
  storeId,
  inStore,
  onAdd,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  storeId: string | null;
  inStore: boolean;
  onAdd: (item: ScannedVariantResult) => AddResult;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [value, setValue] = React.useState('');
  const [pending, setPending] = React.useState(false);
  const [feedback, setFeedback] = React.useState<Feedback>(null);
  const [lastSku, setLastSku] = React.useState<string | null>(null);

  const focusInput = React.useCallback(() => {
    // Focus after dialog/drawer mount and focus management settles.
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    });
  }, []);

  React.useEffect(() => {
    if (open) {
      setValue('');
      setFeedback(null);
      setLastSku(null);
      const t = window.setTimeout(() => focusInput(), 60);
      return () => window.clearTimeout(t);
    }
  }, [open, focusInput]);

  const submitBarcode = async (raw?: string) => {
    const barcode = (raw ?? value).trim();
    if (!barcode) {
      setFeedback({ tone: 'error', message: 'Scan a barcode first.' });
      focusInput();
      return;
    }
    if (!storeId) {
      setFeedback({ tone: 'error', message: 'Choose a store before scanning products.' });
      focusInput();
      return;
    }
    if (pending) return;

    setPending(true);
    setFeedback(null);
    const result = await scanBarcodeAction({ barcode, storeId });
    setPending(false);

    if (!result.ok) {
      setFeedback({ tone: 'error', message: result.error });
      setValue('');
      focusInput();
      return;
    }

    const add = onAdd(result.data);
    if (!add.ok) {
      setFeedback({ tone: 'error', message: add.message, sku: result.data.sku });
      setValue('');
      focusInput();
      return;
    }

    setLastSku(result.data.sku);
    setFeedback({ tone: add.tone ?? 'success', message: add.message, sku: result.data.sku });
    setValue('');
    focusInput();
  };

  return (
    <ResponsiveDialog mobileDefaultHeight={0.70}
      open={open}
      onOpenChange={onOpenChange}
      title={
        <span className="flex items-center gap-2">
          <ScanBarcode className="size-5" /> Scan product
        </span>
      }
      description="Scan a barcode with your USB/Bluetooth scanner. Each scan adds the matching variant to the order."
      maxWidth="max-w-lg"
      mobilePresentation="dialog"
      footer={
        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
          Close
        </Button>
      }
    >
      <div className="space-y-4">
        <div className="rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-sm">
          <div className="flex items-center gap-2 font-medium text-foreground">
            <span className="relative flex size-2.5">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60" />
              <span className="relative inline-flex size-2.5 rounded-full bg-primary" />
            </span>
            Ready to scan
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Focus stays in the barcode field while this dialog is open. Press Escape to close.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            e.stopPropagation();
            void submitBarcode();
          }}
          className="space-y-2"
        >
          <label htmlFor="barcode-scan-input" className="text-sm font-medium">
            Barcode
          </label>
          <div className="flex gap-2">
            <div className="relative flex-1">
              <Barcode className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                ref={inputRef}
                id="barcode-scan-input"
                value={value}
                onChange={(e) => setValue(e.target.value)}
                onBlur={(e) => {
                  if (!open || pending) return;
                  const next = e.relatedTarget as HTMLElement | null;
                  // Allow dialog buttons to be clicked without fighting focus.
                  if (next && next.closest('button')) return;
                  focusInput();
                }}
                placeholder="Scan barcode here"
                className="pl-9 font-mono"
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                inputMode="numeric"
                disabled={pending}
              />
            </div>
            <Button type="submit" disabled={pending || !value.trim()}>
              {pending ? <Loader2 className="size-4 animate-spin" /> : 'Add'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            {inStore
              ? 'In-store mode: scanned items must be available in stock.'
              : 'Online mode: out-of-stock scans are added as pre-order/shortage lines with a warning.'}
          </p>
        </form>

        <div aria-live="polite" className="min-h-[56px]">
          {pending ? (
            <div className="flex items-center gap-2 rounded-md border bg-muted/30 px-3 py-2 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" /> Looking up barcode…
            </div>
          ) : feedback ? (
            <div
              className={`flex items-start gap-2 rounded-md border px-3 py-2 text-sm ${
                feedback.tone === 'error'
                  ? 'border-destructive/40 bg-destructive/5 text-destructive'
                  : feedback.tone === 'warning'
                    ? 'border-warning/40 bg-warning/10 text-foreground'
                    : 'border-success/40 bg-success/10 text-foreground'
              }`}
              role={feedback.tone === 'error' ? 'alert' : 'status'}
            >
              {feedback.tone === 'error' ? (
                <TriangleAlert className="mt-0.5 size-4 shrink-0" />
              ) : (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
              )}
              <div className="min-w-0">
                <p className="break-words">{feedback.message}</p>
                {feedback.sku ? <p className="mt-0.5 font-mono text-xs opacity-80">{feedback.sku}</p> : null}
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-dashed px-3 py-2 text-sm text-muted-foreground">
              Waiting for a scan.
            </div>
          )}
        </div>

        <div className="text-xs text-muted-foreground">
          {lastSku ? (
            <span>
              Last added: <span className="font-mono">{lastSku}</span>
            </span>
          ) : (
            <span>No scans yet.</span>
          )}
        </div>
      </div>
    </ResponsiveDialog>
  );
}
