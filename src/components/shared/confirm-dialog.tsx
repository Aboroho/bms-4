'use client';

import * as React from 'react';
import { AlertTriangle } from 'lucide-react';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';

/**
 * Confirmation dialog for destructive/high-impact operations.
 *
 * Explains stock, courier and financial effects in plain language and, when
 * policy requires one, enforces a 5–500 character reason before enabling the
 * confirm action.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  effects,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'destructive',
  requireReason = false,
  reasonLabel = 'Reason',
  reasonPlaceholder = 'Explain why this is happening (at least 5 characters)',
  loading = false,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: React.ReactNode;
  effects?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'destructive' | 'default';
  requireReason?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  loading?: boolean;
  onConfirm: (reason: string) => void;
}) {
  const [reason, setReason] = React.useState('');
  React.useEffect(() => {
    if (!open) setReason('');
  }, [open]);
  const valid = !requireReason || (reason.trim().length >= 5 && reason.trim().length <= 500);

  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="flex items-center gap-2">
            {tone === 'destructive' ? <AlertTriangle className="size-5 text-destructive" /> : null}
            {title}
          </AlertDialogTitle>
          {description ? <AlertDialogDescription className="space-y-2">{description}</AlertDialogDescription> : null}
        </AlertDialogHeader>
        {effects ? <div className="rounded-md border bg-muted/40 p-3 text-sm">{effects}</div> : null}
        {requireReason ? (
          <div className="space-y-1.5">
            <Label htmlFor="confirm-reason">
              {reasonLabel}
              <span className="text-destructive">*</span>
            </Label>
            <Textarea
              id="confirm-reason"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={reasonPlaceholder}
              maxLength={500}
              autoFocus
            />
            <p className="text-xs text-muted-foreground">{reason.trim().length}/500 (minimum 5)</p>
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={loading}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            disabled={!valid || loading}
            className={cn(tone === 'destructive' && 'bg-destructive text-destructive-foreground hover:bg-destructive/90')}
            onClick={(event) => {
              event.preventDefault();
              if (valid) onConfirm(reason.trim());
            }}
          >
            {loading ? 'Working…' : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
