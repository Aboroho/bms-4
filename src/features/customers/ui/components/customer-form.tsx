'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useFieldArray, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { toast } from 'sonner';
import { Plus, Save, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Switch } from '@/components/ui/switch';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { FieldRow, FormField } from '@/components/shared/form-field';
import { FormBanner } from '@/components/shared/form-banner';
import { DistrictSelect, UpazilaSelect } from '@/components/shared/location-selects';
import { AddressAnalysisDialog, CheckAddressButton, useAddressAnalysis } from '@/components/shared/address-analysis';
import { applyServerFieldErrors, focusOnInvalid } from '@/lib/forms/focus';
import { createCustomerAction, updateCustomerAction } from '@/features/customers/server/actions';
import type { CustomerInput } from '@/features/customers/schemas/customers.schema';
import { customerSchema } from '@/features/customers/schemas/customers.schema';

type FormValues = {
  name: string;
  primaryPhone: string;
  altPhone: string;
  email: string;
  notes: string;
  addresses: Array<{ id?: string | null; label: string; addressLine: string; district: string; upazila: string; postCode: string; isDefault: boolean }>;
};

export function CustomerForm({ initial }: { initial: (CustomerInput & { id?: string }) | null }) {
  const router = useRouter();
  const isEdit = Boolean(initial?.id);
  const [serverError, setServerError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const form = useForm<FormValues>({
    resolver: zodResolver(customerSchema) as never,
    defaultValues: {
      name: initial?.name ?? '',
      primaryPhone: initial?.primaryPhone ?? '',
      altPhone: initial?.altPhone ?? '',
      email: initial?.email ?? '',
      notes: initial?.notes ?? '',
      addresses:
        initial?.addresses && initial.addresses.length > 0
          ? initial.addresses.map((address) => ({
              id: address.id,
              label: address.label ?? '',
              addressLine: address.addressLine,
              district: address.district,
              upazila: address.upazila ?? '',
              postCode: address.postCode ?? '',
              isDefault: address.isDefault,
            }))
          : [{ label: 'Home', addressLine: '', district: '', upazila: '', postCode: '', isDefault: true }],
    },
  });
  const addresses = useFieldArray({ control: form.control, name: 'addresses' });

  // Address analysis for the address card being checked (see
  // `address-analysis.tsx`): runs on blur after a change or via the button,
  // never per keystroke. Accept writes the suggested pair through setValue,
  // keeping the district-change clearing rule intact; the address text itself
  // is never modified.
  const analysis = useAddressAnalysis();
  const [analysisIndex, setAnalysisIndex] = React.useState(0);
  const analysisAddress = form.watch(`addresses.${analysisIndex}.addressLine`);
  const analysisDistrict = form.watch(`addresses.${analysisIndex}.district`);
  const analysisUpazila = form.watch(`addresses.${analysisIndex}.upazila`) ?? '';
  const handleAnalysisAccept = (patch: { district: string; area?: string; clearArea?: boolean }) => {
    form.setValue(`addresses.${analysisIndex}.district`, patch.district, { shouldValidate: true });
    if (patch.area !== undefined) form.setValue(`addresses.${analysisIndex}.upazila`, patch.area, { shouldValidate: true });
    else if (patch.clearArea) form.setValue(`addresses.${analysisIndex}.upazila`, '', { shouldValidate: true });
  };
  const errors = form.formState.errors;

  const onSubmit = form.handleSubmit(async (values) => {
    setServerError(null);
    setPending(true);
    const payload = {
      ...values,
      altPhone: values.altPhone || undefined,
      email: values.email || '',
      addresses: values.addresses.map((address: FormValues['addresses'][number]) => ({
        ...address,
        label: address.label || undefined,
        upazila: address.upazila || undefined,
        postCode: address.postCode || undefined,
      })),
      ...(isEdit ? { id: initial?.id } : {}),
    };
    const result = isEdit ? await updateCustomerAction(payload) : await createCustomerAction(payload);
    setPending(false);
    if (result.ok) {
      toast.success(isEdit ? 'Customer updated.' : 'Customer created.');
      router.push(`/customers/${result.data.id}`);
      router.refresh();
      return;
    }
    setServerError(result.error);
    if (result.fieldErrors) {
      const fields: Record<string, string[]> = {};
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        const path = field.split('.');
        if ((path[0] === 'name' || path[0] === 'primaryPhone' || path[0] === 'altPhone' || path[0] === 'email') && path.length === 1) {
          fields[path[0]] = messages;
        }
      }
      applyServerFieldErrors(form, fields, ['name', 'primaryPhone', 'altPhone', 'email']);
    }
  }, focusOnInvalid(form));

  return (
    <form onSubmit={onSubmit} className="grid gap-5 lg:grid-cols-[1fr_360px]" noValidate>
      {serverError ? (
        <div className="lg:col-span-2">
          <FormBanner title="Could not save customer" description={serverError} />
        </div>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Customer details</CardTitle>
        </CardHeader>
        <CardContent>
          <FieldRow className="gap-4">
          <FormField id="name" label="Full name" required error={errors.name?.message}>
            <Input id="name" {...form.register('name')} />
          </FormField>
          <FormField id="primaryPhone" label="Primary phone" required hint="Bangladeshi mobile, e.g. 01712345678" error={errors.primaryPhone?.message}>
            <Input id="primaryPhone" inputMode="tel" {...form.register('primaryPhone')} />
          </FormField>
          <FormField id="altPhone" label="Alternate phone" error={errors.altPhone?.message}>
            <Input id="altPhone" inputMode="tel" {...form.register('altPhone')} />
          </FormField>
          <FormField id="email" label="Email" error={errors.email?.message}>
            <Input id="email" type="email" {...form.register('email')} />
          </FormField>
          <FormField id="notes" label="Notes" className="col-span-full">
            <Textarea id="notes" rows={3} {...form.register('notes')} />
          </FormField>
          </FieldRow>
        </CardContent>
      </Card>

      <div className="space-y-5">
        <Card>
          <CardHeader className="flex-row items-center justify-between space-y-0">
            <CardTitle className="text-base">Delivery addresses</CardTitle>
            <Button type="button" size="sm" variant="outline" onClick={() => addresses.append({ label: '', addressLine: '', district: '', upazila: '', postCode: '', isDefault: addresses.fields.length === 0 })}>
              <Plus className="size-3.5" /> Add
            </Button>
          </CardHeader>
          <CardContent className="space-y-3">
            {addresses.fields.length === 0 ? <p className="text-sm text-muted-foreground">No saved addresses. Add one to speed up order entry.</p> : null}
            {addresses.fields.map((field, index) => (
              <div key={field.id} className="space-y-2 rounded-lg border p-3">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Address {index + 1}</p>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => {
                      if (addresses.fields.length === 1) {
                        form.setValue('addresses', [{ label: '', addressLine: '', district: '', upazila: '', postCode: '', isDefault: true }]);
                      } else {
                        addresses.remove(index);
                      }
                    }}
                    aria-label="Remove address"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
                <FieldRow className="gap-2">
                  <FormField id={`label-${index}`} label="Label">
                    <Input id={`label-${index}`} placeholder="Home / Office" {...form.register(`addresses.${index}.label`)} />
                  </FormField>
                  <FormField id={`district-${index}`} label="District" required error={errors.addresses?.[index]?.district?.message}>
                    <DistrictSelect
                      id={`district-${index}`}
                      value={form.watch(`addresses.${index}.district`)}
                      invalid={Boolean(errors.addresses?.[index]?.district?.message)}
                      onChange={(value) => {
                        // A thana from the previous district no longer applies.
                        form.setValue(`addresses.${index}.district`, value, { shouldValidate: true });
                        form.setValue(`addresses.${index}.upazila`, '');
                      }}
                    />
                  </FormField>
                  <FormField id={`addressLine-${index}`} label="Address" required className="col-span-full" error={errors.addresses?.[index]?.addressLine?.message}>
                    <Input
                      id={`addressLine-${index}`}
                      placeholder="House, road, area"
                      {...form.register(`addresses.${index}.addressLine`)}
                      onFocus={() => analysis.noteFocus(String(form.getValues(`addresses.${index}.addressLine`) ?? ''))}
                      onBlur={(event) => {
                        form.register(`addresses.${index}.addressLine`).onBlur(event);
                        setAnalysisIndex(index);
                        analysis.analyzeOnBlur(String(event.target.value ?? ''));
                      }}
                    />
                    <div className="mt-1">
                      <CheckAddressButton
                        onClick={() => {
                          setAnalysisIndex(index);
                          analysis.analyzeNow(String(form.getValues(`addresses.${index}.addressLine`) ?? ''));
                        }}
                        disabled={!String(form.getValues(`addresses.${index}.addressLine`) ?? '').trim()}
                      />
                    </div>
                  </FormField>
                  <FormField
                    id={`upazila-${index}`}
                    label="Area/Thana"
                    optionalLabel="(optional)"
                    error={errors.addresses?.[index]?.upazila?.message}
                  >
                    <UpazilaSelect
                      id={`upazila-${index}`}
                      district={form.watch(`addresses.${index}.district`)}
                      value={form.watch(`addresses.${index}.upazila`) ?? ''}
                      onChange={(value) => form.setValue(`addresses.${index}.upazila`, value, { shouldValidate: true })}
                    />
                  </FormField>
                  <FormField id={`postCode-${index}`} label="Post code">
                    <Input id={`postCode-${index}`} {...form.register(`addresses.${index}.postCode`)} />
                  </FormField>
                </FieldRow>
                <label className="flex items-center gap-2 text-xs text-muted-foreground">
                  <Switch checked={form.watch(`addresses.${index}.isDefault`)} onCheckedChange={(checked) => form.setValue(`addresses.${index}.isDefault`, checked)} aria-label={`Default address ${index + 1}`} />
                  Use as default address
                </label>
              </div>
            ))}
          </CardContent>
        </Card>
        <AddressAnalysisDialog
          open={analysis.open}
          onOpenChange={analysis.setOpen}
          address={analysisAddress}
          currentDistrict={analysisDistrict}
          currentArea={analysisUpazila}
          onAccept={handleAnalysisAccept}
        />
        <div className="flex flex-col gap-2">
          <Button type="submit" loading={pending}>
            <Save className="size-4" /> {isEdit ? 'Save customer' : 'Create customer'}
          </Button>
          <Button type="button" variant="outline" onClick={() => router.back()}>
            Cancel
          </Button>
        </div>
      </div>
    </form>
  );
}
