import { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { ApiError } from '@/api/client';
import { useCreateSupplier } from '@/features/suppliers/api';
import type { SupplierPayload } from '@/api/types';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Textarea } from '@/components/ui/inputs';

export default function NewSupplierScreen() {
  const create = useCreateSupplier();
  const [name, setName] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [address, setAddress] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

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
      const result = await create.mutateAsync(payload);
      router.replace({ pathname: '/suppliers/[id]', params: { id: result.id } } as never);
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
          <Field label="Phone (optional but validated)">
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
          loading={create.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          Create supplier
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
