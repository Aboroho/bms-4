import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { ApiError } from '@/api/client';
import { useGeneralSettings, useSaveGeneralSettings } from '@/features/settings/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { Spinner } from '@/components/ui/overlays';
import { ErrorState } from '@/components/shared/states';

export default function GeneralSettingsScreen() {
  const settings = useGeneralSettings();
  const save = useSaveGeneralSettings();

  const [form, setForm] = useState({
    businessName: '',
    address: '',
    phone: '',
    email: '',
    logoUrl: '',
    dateFormat: 'DD MMM YYYY',
    timeFormat: '24h',
    numberFormat: 'en-IN',
    lowStockThreshold: '5',
    orderAttentionHours: '24',
    defaultDeliveryCharge: '0',
  });
  const [hydrated, setHydrated] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);

  useEffect(() => {
    const data = settings.data;
    if (!data || hydrated) return;
    setForm((current) => ({
      ...current,
      businessName: String(data.businessName ?? ''),
      address: String(data.address ?? ''),
      phone: String(data.phone ?? ''),
      email: String(data.email ?? ''),
      logoUrl: String(data.logoUrl ?? ''),
      dateFormat: String(data.dateFormat ?? current.dateFormat),
      timeFormat: String(data.timeFormat ?? current.timeFormat),
      numberFormat: String(data.numberFormat ?? current.numberFormat),
      lowStockThreshold: String(data.lowStockThreshold ?? current.lowStockThreshold),
      orderAttentionHours: String(data.orderAttentionHours ?? current.orderAttentionHours),
      defaultDeliveryCharge: String(data.defaultDeliveryCharge ?? current.defaultDeliveryCharge),
    }));
    setHydrated(true);
  }, [settings.data, hydrated]);

  const submit = async () => {
    setSubmitError(null);
    const next: Record<string, string> = {};
    if (form.businessName.trim().length < 2) next.businessName = 'Enter the business name';
    if (form.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email)) next.email = 'Enter a valid email';
    if (!/^\d+$/.test(form.lowStockThreshold)) next.lowStockThreshold = 'Whole number';
    if (!/^\d+$/.test(form.orderAttentionHours)) next.orderAttentionHours = 'Whole number';
    if (!/^\d+(\.\d{1,2})?$/.test(form.defaultDeliveryCharge)) next.defaultDeliveryCharge = 'Valid amount';
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    try {
      await save.mutateAsync({
        businessName: form.businessName.trim(),
        address: form.address.trim(),
        phone: form.phone.trim(),
        email: form.email.trim(),
        logoUrl: form.logoUrl.trim(),
        dateFormat: form.dateFormat as 'DD MMM YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD',
        timeFormat: form.timeFormat as '12h' | '24h',
        numberFormat: form.numberFormat as 'en-IN' | 'en-US',
        lowStockThreshold: Number(form.lowStockThreshold),
        orderAttentionHours: Number(form.orderAttentionHours),
        defaultDeliveryCharge: form.defaultDeliveryCharge,
      });
    } catch (error) {
      if (error instanceof ApiError) {
        const firstField = error.fieldErrors ? Object.values(error.fieldErrors)[0]?.[0] : undefined;
        setSubmitError(firstField ? `${error.message} — ${firstField}` : error.message);
      } else {
        setSubmitError('Could not save settings.');
      }
    }
  };

  if (settings.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="General settings" />
        <Spinner />
      </View>
    );
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1">
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 140 }} keyboardShouldPersistTaps="handled">
        {settings.isError && <ErrorState error={settings.error} onRetry={() => settings.refetch()} compact />}
        {submitError && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{submitError}</UText>
          </View>
        )}

        <SectionCard title="Business">
          <Field label="Business name" required error={errors.businessName}>
            <Input value={form.businessName} onChangeText={(value) => setForm((current) => ({ ...current, businessName: value }))} />
          </Field>
          <Field label="Address">
            <Textarea value={form.address} onChangeText={(value) => setForm((current) => ({ ...current, address: value }))} maxLength={300} />
          </Field>
          <Field label="Phone">
            <Input value={form.phone} onChangeText={(value) => setForm((current) => ({ ...current, phone: value }))} keyboardType="phone-pad" />
          </Field>
          <Field label="Email" error={errors.email}>
            <Input value={form.email} onChangeText={(value) => setForm((current) => ({ ...current, email: value }))} keyboardType="email-address" autoCapitalize="none" />
          </Field>
          <Field label="Logo URL">
            <Input value={form.logoUrl} onChangeText={(value) => setForm((current) => ({ ...current, logoUrl: value }))} autoCapitalize="none" />
          </Field>
        </SectionCard>

        <SectionCard title="Formats">
          <Field label="Date format">
            <Select
              value={form.dateFormat}
              onChange={(value) => setForm((current) => ({ ...current, dateFormat: (value as string) ?? current.dateFormat }))}
              options={[
                { value: 'DD MMM YYYY', label: 'DD MMM YYYY' },
                { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY' },
                { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD' },
              ]}
            />
          </Field>
          <Field label="Time format">
            <Select
              value={form.timeFormat}
              onChange={(value) => setForm((current) => ({ ...current, timeFormat: (value as string) ?? current.timeFormat }))}
              options={[
                { value: '12h', label: '12-hour' },
                { value: '24h', label: '24-hour' },
              ]}
            />
          </Field>
          <Field label="Number format">
            <Select
              value={form.numberFormat}
              onChange={(value) => setForm((current) => ({ ...current, numberFormat: (value as string) ?? current.numberFormat }))}
              options={[
                { value: 'en-IN', label: 'en-IN (1,00,000)' },
                { value: 'en-US', label: 'en-US (100,000)' },
              ]}
            />
          </Field>
        </SectionCard>

        <SectionCard title="Operations">
          <Field label="Low-stock threshold" error={errors.lowStockThreshold}>
            <Input value={form.lowStockThreshold} onChangeText={(value) => setForm((current) => ({ ...current, lowStockThreshold: value }))} keyboardType="number-pad" />
          </Field>
          <Field label="Order attention hours" error={errors.orderAttentionHours}>
            <Input value={form.orderAttentionHours} onChangeText={(value) => setForm((current) => ({ ...current, orderAttentionHours: value }))} keyboardType="number-pad" />
          </Field>
          <Field label="Default delivery charge" error={errors.defaultDeliveryCharge}>
            <Input value={form.defaultDeliveryCharge} onChangeText={(value) => setForm((current) => ({ ...current, defaultDeliveryCharge: value }))} keyboardType="decimal-pad" />
          </Field>
        </SectionCard>
      </ScrollView>

      <View className="absolute bottom-0 left-0 right-0 border-t border-border bg-card px-4 py-3">
        <Button
          size="lg"
          loading={save.isPending}
          onPress={() => {
            submit().catch(() => undefined);
          }}
        >
          Save settings
        </Button>
      </View>
    </KeyboardAvoidingView>
  );
}
