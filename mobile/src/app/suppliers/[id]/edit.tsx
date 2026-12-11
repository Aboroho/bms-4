import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { ApiError } from '@/api/client';
import { useSupplierDetail, useUpdateSupplier } from '@/features/suppliers/api';
import type { SupplierPayload } from '@/api/types';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function EditSupplierScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const supplierId = String(id);
  const detail = useSupplierDetail(supplierId);
  const update = useUpdateSupplier(supplierId);

  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [hydrated, setHydrated] = useState(false);

  if (detail.isLoading || !detail.data) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Edit supplier" />
        {detail.isError ? <ErrorState error={detail.error} onRetry={() => detail.refetch()} /> : <Spinner />}
      </View>
    );
  }

  if (!hydrated) {
    // Seed the form once from the loaded record.
    setName(detail.data.name);
    setContactPerson(detail.data.contactPerson ?? '');
    setPhone(detail.data.phone ?? '');
    setEmail(detail.data.email ?? '');
    setAddress(detail.data.address ?? '');
    setNote(detail.data.note ?? '');
    setHydrated(true);
  }

  const submit = async () => {
    setSubmitError(null);
    const payload: SupplierPayload = {
      name: name.trim(),
      contactPerson: contactPerson.trim() || null,
      phone: phone.trim() || null,
      email: email.trim() || null,
      address: address.trim() || null,
      note: note.trim() || null,
    };
    const next: Record<string, string> = {};
    if (payload.name.length < 2) next.name = 'Name must be at least 2 characters';
    if (payload.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(payload.email)) next.email = 'Enter a valid email';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    try {
      await update.mutateAsync(payload);
      router.back();
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save the supplier.');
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
        <SectionCard title="Supplier">
          <Field label="Name" required error={errors.name}>
            <Input value={name} onChangeText={setName} />
          </Field>
          <Field label="Contact person">
            <Input value={contactPerson} onChangeText={setContactPerson} />
          </Field>
          <Field label="Phone">
            <Input value={phone} onChangeText={setPhone} keyboardType="phone-pad" />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" />
          </Field>
          <Field label="Address">
            <Input value={address} onChangeText={setAddress} />
          </Field>
          <Field label="Note">
            <Textarea value={note} onChangeText={setNote} maxLength={500} />
          </Field>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={update.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          Save changes
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
