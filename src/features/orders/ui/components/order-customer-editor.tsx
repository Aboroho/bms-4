'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Check, UserRound } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { FormField } from '@/components/shared/form-field';
import { DistrictSelect } from '@/components/shared/location-selects';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { updateOrderAction } from '@/features/orders/server/actions';
import { generateIdempotencyKey } from '@/lib/utils';

export type EditableCustomer = {
  name: string;
  phone: string;
  altPhone: string;
  address: string;
  district: string;
  upazila: string;
  note: string;
};

/**
 * Fix a customer's details without opening the whole order form.
 *
 * The common case is a customer who gave the wrong number or moved flats. Going
 * through "Edit order" for that means re-loading the basket, the picker and the
 * payment summary — a lot of surface area to change two fields, and every one of
 * them an opportunity to alter something by accident.
 *
 * This saves through the same update path with the lines untouched.
 */
export function OrderCustomerEditor({
  orderId,
  version,
  customer: initial,
  lines,
  deliveryCharge,
  orderDiscountType,
  orderDiscountValue,
  notes,
  canEdit,
  requiresReason = false,
}: {
  orderId: string;
  version: number;
  customer: EditableCustomer;
  lines: Array<{ stockItemId: string; quantity: number; unitPrice: string; discountType: 'FIXED' | 'PERCENT' | null; discountValue: string | null }>;
  deliveryCharge: string;
  orderDiscountType: 'FIXED' | 'PERCENT' | null;
  orderDiscountValue: string | null;
  notes: { internal: string | null; courier: string | null };
  canEdit: boolean;
  requiresReason?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [form, setForm] = React.useState<EditableCustomer>(initial);
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const [reason, setReason] = React.useState('');

  if (!canEdit) return null;

  const openEditor = () => {
    setForm(initial);
    setError(null);
    setFieldErrors({});
    setReason('');
    setOpen(true);
  };

  const set = (field: keyof EditableCustomer, value: string) => setForm((current) => ({ ...current, [field]: value }));

  const save = async () => {
    const next: Record<string, string> = {};
    if (form.name.trim().length < 2) next.customerName = 'Enter the customer name';
    if (!/^01[3-9]\d{8}$/.test(form.phone.replace(/[^\d]/g, '').replace(/^880/, '0'))) {
      next.customerPhone = 'Enter a valid mobile number (01XXXXXXXXX)';
    }
    if (form.address.trim().length < 3) next.deliveryAddress = 'Enter the delivery address';
    if (form.district.trim().length < 2) next.deliveryDistrict = 'Choose the district';
    setFieldErrors(next);
    if (Object.keys(next).length > 0) return;
    if (requiresReason && reason.trim().length < 5) {
      setError('This restricted order edit needs a reason of at least 5 characters.');
      return;
    }

    setPending(true);
    setError(null);
    const result = await updateOrderAction({
      orderId,
      expectedVersion: version,
      customerName: form.name.trim(),
      customerPhone: form.phone.trim(),
      customerAltPhone: form.altPhone.trim() || null,
      deliveryAddress: form.address.trim(),
      deliveryDistrict: form.district.trim(),
      deliveryUpazila: form.upazila.trim() || null,
      deliveryNote: form.note.trim() || null,
      internalNote: notes.internal,
      courierNote: notes.courier ?? undefined,
      lines,
      deliveryCharge,
      orderDiscountType,
      orderDiscountValue,
      reason: reason.trim() || null,
      idempotencyKey: generateIdempotencyKey(),
    });
    setPending(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    toast.success('Customer details updated.');
    setOpen(false);
    router.refresh();
  };

  return (
    <>
      <Button type="button" size="sm" variant="soft" className="gap-1" onClick={openEditor}>
        <UserRound className="size-3.5" /> Edit customer
      </Button>

      <ResponsiveDialog mobileDefaultHeight={0.74}
        open={open}
        onOpenChange={setOpen}
        title="Edit customer & delivery"
        description={requiresReason
          ? 'Changes apply to this order. A reason is required for restricted edits after dispatch, courier booking, or settlement.'
          : 'Changes apply to this order. Saved addresses on the customer profile are updated to match.'}
        maxWidth="max-w-xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void save()} loading={pending} disabled={pending || (requiresReason && reason.trim().length < 5)}>
              <Check className="size-4" /> Save details
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {error ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/5 px-2.5 py-2 text-xs text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          {requiresReason ? (
            <label className="block space-y-1.5 text-xs font-medium">
              <span>Reason for this restricted edit (required)</span>
              <Textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={2} maxLength={500} placeholder="Why are these customer or delivery details being corrected?" />
            </label>
          ) : null}
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="edit-customer-name" label="Customer name" required error={fieldErrors.customerName} className="sm:col-span-2">
              <Input id="edit-customer-name" value={form.name} onChange={(event) => set('name', event.target.value)} />
            </FormField>
            <FormField id="edit-customer-phone" label="Mobile number" required error={fieldErrors.customerPhone}>
              <Input id="edit-customer-phone" inputMode="tel" value={form.phone} onChange={(event) => set('phone', event.target.value)} />
            </FormField>
            <FormField id="edit-customer-alt" label="Alternate phone" optionalLabel="(optional)">
              <Input id="edit-customer-alt" inputMode="tel" value={form.altPhone} onChange={(event) => set('altPhone', event.target.value)} />
            </FormField>
            <FormField id="edit-address" label="Delivery address" required error={fieldErrors.deliveryAddress} className="sm:col-span-2">
              <Input id="edit-address" value={form.address} onChange={(event) => set('address', event.target.value)} />
            </FormField>
            <FormField id="edit-district" label="District" required error={fieldErrors.deliveryDistrict}>
              <DistrictSelect
                id="edit-district"
                value={form.district}
                onChange={(value) => {
                  set('district', value);
                  if (value !== form.district) set('upazila', '');
                }}
              />
            </FormField>
            <FormField id="edit-upazila" label="Upazila / Thana" optionalLabel="(optional)">
              <Input id="edit-upazila" value={form.upazila} onChange={(event) => set('upazila', event.target.value)} />
            </FormField>
            <FormField id="edit-note" label="Delivery note" hint="Shown to the courier." className="sm:col-span-2">
              <Textarea id="edit-note" rows={2} value={form.note} onChange={(event) => set('note', event.target.value)} />
            </FormField>
          </div>
        </div>
      </ResponsiveDialog>
    </>
  );
}
