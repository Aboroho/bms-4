import { useMemo, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { ApiError } from '@/api/client';
import { isValidAmount } from '@/lib';
import { useCreateCustomer, useUpdateCustomer } from '@/features/customers/api';
import type { CustomerAddress, CustomerPayload } from '@/api/types';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';

type AddressDraft = { label: string; addressLine: string; district: string; upazila: string; isDefault: boolean };

function validate(customer: CustomerPayload): Record<string, string> {
  const errors: Record<string, string> = {};
  if (customer.name.trim().length < 2) errors.name = 'Name must be at least 2 characters';
  if (!/^01[3-9]\d{8}$/.test(customer.primaryPhone)) errors.primaryPhone = 'Enter a valid phone (01XXXXXXXXX)';
  customer.addresses.forEach((address, index) => {
    if (address.addressLine.trim().length < 3) errors[`address.${index}.addressLine`] = 'Address must be at least 3 characters';
    if (address.district.trim().length < 2) errors[`address.${index}.district`] = 'Choose a district';
  });
  return errors;
}

export function CustomerForm({ mode, customerId, initial }: {
  mode: 'create' | 'edit';
  customerId?: string;
  initial?: { customer: CustomerPayload };
}) {
  const start = initial?.customer;
  const createCustomer = useCreateCustomer();
  const updateCustomer = useUpdateCustomer(customerId ?? '');

  const [name, setName] = useState(start?.name ?? '');
  const [primaryPhone, setPrimaryPhone] = useState(start?.primaryPhone ?? '');
  const [altPhone, setAltPhone] = useState(start?.altPhone ?? '');
  const [email, setEmail] = useState(start?.email ?? '');
  const [notes, setNotes] = useState(start?.notes ?? '');
  const [addresses, setAddresses] = useState<AddressDraft[]>(
    start?.addresses.map((address) => ({
      label: address.label ?? '',
      addressLine: address.addressLine,
      district: address.district,
      upazila: address.upazila ?? '',
      isDefault: address.isDefault ?? false,
    })) ?? [],
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  const payload = useMemo<CustomerPayload>(
    () => ({
      name: name.trim(),
      primaryPhone,
      altPhone: altPhone.trim() || null,
      email: email.trim() || null,
      notes: notes.trim() || null,
      addresses: addresses.map((address) => ({
        label: address.label.trim() || null,
        addressLine: address.addressLine.trim(),
        district: address.district.trim(),
        upazila: address.upazila.trim() || null,
        isDefault: address.isDefault ?? false,
      })),
    }),
    [name, primaryPhone, altPhone, email, notes, addresses],
  );

  const submit = async () => {
    setSubmitError(null);
    const next = validate(payload);
    if (addresses.length > 10) next.addresses = 'A customer can have at most 10 addresses';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    try {
      if (mode === 'create') {
        const result = await createCustomer.mutateAsync(payload);
        router.replace({ pathname: '/customers/[id]', params: { id: result.id } } as never);
      } else {
        await updateCustomer.mutateAsync(payload);
        router.back();
      }
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save the customer.');
      }
    }
  };

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        <SectionCard title="Identity">
          <Field label="Full name" required error={errors.name}>
            <Input value={name} onChangeText={setName} autoCapitalize="words" />
          </Field>
          <Field label="Primary phone" required error={errors.primaryPhone} hint="01XXXXXXXXX — the backend normalizes +880/880 formats.">
            <Input value={primaryPhone} onChangeText={setPrimaryPhone} keyboardType="phone-pad" />
          </Field>
          <Field label="Alternate phone" error={errors.altPhone}>
            <Input value={altPhone} onChangeText={setAltPhone} keyboardType="phone-pad" />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
          </Field>
        </SectionCard>

        <SectionCard
          title={`Addresses (${addresses.length}/10)`}
          action={
            addresses.length < 10 ? (
              <Button
                variant="outline"
                size="sm"
                onPress={() => {
                  setAddresses((current) => [
                    ...current,
                    { label: '', addressLine: '', district: '', upazila: '', isDefault: current.length === 0 },
                  ]);
                }}
              >
                Add
              </Button>
            ) : undefined
          }
        >
          {addresses.length === 0 && <UText variant="caption">No addresses yet.</UText>}
          {addresses.map((address, index) => (
            <View key={index} className="rounded-xl border border-border p-3 gap-2">
              <View className="flex-row items-center justify-between">
                <UText className="text-sm font-semibold">Address {index + 1}</UText>
                <View className="flex-row gap-2">
                  <Button
                    variant="ghost"
                    size="sm"
                    onPress={() =>
                      setAddresses((current) => current.map((row, i) => (i === index ? { ...row, isDefault: !row.isDefault } : row)))
                    }
                  >
                    {address.isDefault ? 'Default ✓' : 'Set default'}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    labelClassName="text-destructive"
                    onPress={() => setAddresses((current) => current.filter((_, i) => i !== index))}
                  >
                    Remove
                  </Button>
                </View>
              </View>
              <Field label="Label (Home, Office…)" error={errors[`address.${index}.label`]}>
                <Input value={address.label} onChangeText={(value) => setAddresses((current) => current.map((row, i) => (i === index ? { ...row, label: value } : row)))} />
              </Field>
              <Field label="Street address" required error={errors[`address.${index}.addressLine`]}>
                <Input
                  value={address.addressLine}
                  onChangeText={(value) => setAddresses((current) => current.map((row, i) => (i === index ? { ...row, addressLine: value } : row)))}
                />
              </Field>
              <Field label="District" required error={errors[`address.${index}.district`]}>
                <Input
                  value={address.district}
                  onChangeText={(value) => setAddresses((current) => current.map((row, i) => (i === index ? { ...row, district: value } : row)))}
                  placeholder="e.g. Dhaka"
                />
              </Field>
              <Field label="Upazila / area">
                <Input
                  value={address.upazila}
                  onChangeText={(value) => setAddresses((current) => current.map((row, i) => (i === index ? { ...row, upazila: value } : row)))}
                />
              </Field>
            </View>
          ))}
        </SectionCard>

        <SectionCard title="Notes">
          <Field label="Notes">
            <Textarea value={notes} onChangeText={setNotes} maxLength={1000} />
          </Field>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={createCustomer.isPending || updateCustomer.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          {mode === 'create' ? 'Create customer' : 'Save changes'}
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
