'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { focusOnInvalid, focusField } from '@/lib/forms/focus';
import { createSupplierAction, updateSupplierAction } from '@/features/suppliers/server/actions';
import { supplierSchema } from '@/features/suppliers/schemas/suppliers.schema';

type SupplierValues = {
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  address: string;
  note: string;
  isActive: boolean;
};

const blank: SupplierValues = { name: '', contactPerson: '', phone: '', email: '', address: '', note: '', isActive: true };

export type SupplierInitial = SupplierValues & { id: string };

/**
 * Create and edit share one modal. Cleared optional inputs are sent as null so
 * the backend stores "empty" rather than an empty string.
 */
export function SupplierDialog({
  trigger,
  initial,
}: {
  trigger: React.ReactNode;
  initial?: SupplierInitial;
}) {
  const router = useRouter();
  const isEdit = Boolean(initial);
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState(false);
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<Record<string, string>>({});
  const form = useForm<SupplierValues>({ resolver: zodResolver(supplierSchema) as never, defaultValues: initial ?? blank });

  React.useEffect(() => {
    if (!open) return;
    form.reset(initial ?? blank);
    setServerError(null);
    setFieldErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = form.handleSubmit(async (values) => {
    setPending(true);
    setServerError(null);
    setFieldErrors({});
    const payload = {
      name: values.name,
      contactPerson: values.contactPerson || null,
      phone: values.phone || null,
      email: values.email || null,
      address: values.address || null,
      note: values.note || null,
      isActive: values.isActive,
    };
    const result = initial ? await updateSupplierAction({ ...payload, id: initial.id }) : await createSupplierAction(payload);
    setPending(false);
    if (result.ok) {
      toast.success(initial ? 'Supplier updated.' : 'Supplier created.');
      setOpen(false);
      router.refresh();
      return;
    }
    setServerError(result.error);
    if (result.fieldErrors) {
      const mapped: Record<string, string> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) mapped[field] = messages[0] ?? '';
      setFieldErrors(mapped);
      const first = Object.keys(mapped)[0];
      // Dialog field ids are prefixed with the model name.
      if (first) window.setTimeout(() => focusField(`supplier-${first}`), 60);
    }
  }, focusOnInvalid(form));

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <span onClick={() => setOpen(true)} className="contents">
        {trigger}
      </span>
      {/*
       * Eight fields and a validation summary: a modal on a phone is where the
       * keyboard eats the form. The drawer keeps the footer visible.
       */}
      <ResponsiveDialog mobileDefaultHeight={0.62}
        open={open}
        onOpenChange={setOpen}
        title={isEdit ? 'Edit supplier' : 'Add supplier'}
        description="Purchases keep a copy of these details, so later edits never change past purchases."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="supplier-form" loading={pending}>
              {isEdit ? 'Save' : 'Create supplier'}
            </Button>
          </>
        }
      >
        <form id="supplier-form" onSubmit={submit} className="space-y-4" noValidate>
          {serverError ? <FormBanner title="Could not save supplier" description={serverError} /> : null}
          <FormField id="supplier-name" label="Name" required error={fieldErrors.name}>
            <Input id="supplier-name" {...form.register('name')} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="supplier-contact" label="Contact person" error={fieldErrors.contactPerson}>
              <Input id="supplier-contact" {...form.register('contactPerson')} />
            </FormField>
            <FormField id="supplier-phone" label="Phone" error={fieldErrors.phone}>
              <Input id="supplier-phone" inputMode="tel" {...form.register('phone')} />
            </FormField>
          </div>
          <FormField id="supplier-email" label="Email" error={fieldErrors.email}>
            <Input id="supplier-email" type="email" {...form.register('email')} />
          </FormField>
          <FormField id="supplier-address" label="Address" error={fieldErrors.address}>
            <Textarea id="supplier-address" rows={2} {...form.register('address')} />
          </FormField>
          <FormField id="supplier-note" label="Note" error={fieldErrors.note}>
            <Textarea id="supplier-note" rows={2} {...form.register('note')} />
          </FormField>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox checked={form.watch('isActive')} onCheckedChange={(value) => form.setValue('isActive', value === true)} />
            Active — offered on new purchases
          </label>
        </form>
      </ResponsiveDialog>
    </Dialog>
  );
}
