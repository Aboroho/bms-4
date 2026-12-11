import { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { ApiError } from '@/api/client';
import { formatDateTime } from '@/lib';
import { useClearCourierAccount, useCourierSettings, useRetryWebhookEvent, useSaveCourierAccount } from '@/features/settings/api';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Badge, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Select, Textarea } from '@/components/ui/inputs';
import { ErrorState } from '@/components/shared/states';

const PROVIDERS = [
  { value: 'steadfast', label: 'Steadfast' },
  { value: 'demo', label: 'Demo (staging)' },
  { value: 'manual', label: 'Manual tracking' },
];

export default function CourierSettingsScreen() {
  const courier = useCourierSettings();
  const save = useSaveCourierAccount();
  const clear = useClearCourierAccount();
  const retry = useRetryWebhookEvent();

  const [provider, setProvider] = useState('steadfast');
  const [isActive, setIsActive] = useState(true);
  const [isDefault, setIsDefault] = useState(false);
  const [apiKey, setApiKey] = useState('');
  const [secretKey, setSecretKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [paymentApiPath, setPaymentApiPath] = useState('');
  const [error, setError] = useState<string | null>(null);

  const selected = courier.data?.settings.providers.find((entry) => entry.provider.id === provider);

  const submit = async () => {
    setError(null);
    try {
      await save.mutateAsync({
        provider: provider as 'steadfast' | 'demo' | 'manual',
        isActive,
        isDefault,
        apiKey: apiKey.trim() || null,
        secretKey: secretKey.trim() || null,
        baseUrl: baseUrl.trim() || null,
        paymentApiPath: paymentApiPath.trim() || null,
      });
      setApiKey('');
      setSecretKey('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not save the account.');
    }
  };

  if (courier.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Courier settings" />
        <Spinner />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Courier settings" subtitle="Provider accounts & webhooks" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 60 }} keyboardShouldPersistTaps="handled">
        {courier.isError && <ErrorState error={courier.error} onRetry={() => courier.refetch()} compact />}
        {error && (
          <View className="rounded-xl border border-destructive/40 bg-[#FEF3F2] px-4 py-3">
            <UText className="text-destructive text-sm">{error}</UText>
          </View>
        )}

        <SectionCard title="Effective provider">
          {courier.data?.settings.effective ? (
            <>
              <DetailRow label="Provider" value={courier.data.settings.effective.name} />
              <DetailRow label="Source" value={courier.data.settings.effective.source} />
            </>
          ) : (
            <UText variant="caption">No courier account is configured yet.</UText>
          )}
          <DetailRow label="Webhook path" value={courier.data?.settings.webhookPath} />
          {courier.data?.settings.demoWebhookSecret && (
            <DetailRow label="Demo webhook secret" value={courier.data.settings.demoWebhookSecret} />
          )}
          {!courier.data?.settings.canManage && (
            <UText variant="caption">Only administrators can change courier accounts.</UText>
          )}
        </SectionCard>

        <SectionCard title="Provider accounts">
          {courier.data?.settings.providers.map((entry) => (
            <View key={entry.provider.id} className="rounded-xl border border-border p-3 gap-1">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-semibold">{entry.provider.name}</UText>
                <View className="flex-row gap-1.5">
                  {entry.account?.isActive && <Badge tone="success">Active</Badge>}
                  {entry.account?.isDefault && <Badge tone="info">Default</Badge>}
                  {!entry.account && <Badge tone="neutral">Not configured</Badge>}
                </View>
              </View>
              {entry.account && (
                <UText variant="caption">
                  Key {entry.account.apiKey ? 'set' : 'unset'} · Secret {entry.account.secretKey ? 'set' : 'unset'}
                  {entry.account.baseUrl ? ` · ${entry.account.baseUrl}` : ''}
                </UText>
              )}
              <UText variant="caption">
                {entry.supportsPayments ? 'Supports payment sync' : 'No payment API'}
              </UText>
            </View>
          ))}
        </SectionCard>

        {courier.data?.settings.canManage && (
          <SectionCard title="Configure account">
            <Field label="Provider">
              <Select value={provider} onChange={(value) => setProvider((value as string) ?? 'steadfast')} options={PROVIDERS} />
            </Field>
            <Checkbox checked={isActive} onToggle={setIsActive} label="Active" />
            <Checkbox checked={isDefault} onToggle={setIsDefault} label="Default provider" />
            <Field label="API key" hint={selected?.account?.apiKey ? 'Stored value is masked — type to replace.' : undefined}>
              <Input value={apiKey} onChangeText={setApiKey} autoCapitalize="none" secureTextEntry />
            </Field>
            <Field label="Secret key" hint={selected?.account?.secretKey ? 'Stored value is masked — type to replace.' : undefined}>
              <Input value={secretKey} onChangeText={setSecretKey} autoCapitalize="none" secureTextEntry />
            </Field>
            <Field label="Base URL">
              <Input value={baseUrl} onChangeText={setBaseUrl} autoCapitalize="none" placeholder="https://…" />
            </Field>
            <Field label="Payment API path (optional)">
              <Input value={paymentApiPath} onChangeText={setPaymentApiPath} autoCapitalize="none" />
            </Field>
            <View className="flex-row gap-2">
              <Button
                className="flex-1"
                loading={save.isPending}
                onPress={() => {
                  submit().catch(() => undefined);
                }}
              >
                Save account
              </Button>
              <Button
                variant="outline"
                loading={clear.isPending}
                onPress={() =>
                  clear.mutate(provider, {
                    onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not clear.'),
                  })
                }
              >
                Clear
              </Button>
            </View>
          </SectionCard>
        )}

        <SectionCard title={`Recent webhook events (${(courier.data?.events ?? []).length})`}>
          {(courier.data?.events ?? []).length === 0 && <UText variant="caption">No webhook events yet.</UText>}
          {(courier.data?.events ?? []).slice(0, 10).map((event) => (
            <View key={String(event.id)} className="rounded-xl border border-border p-3 gap-1">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="text-sm font-medium flex-1" numberOfLines={1}>
                  {String(event.type ?? event.event ?? 'event')}
                </UText>
                <Button
                  size="sm"
                  variant="outline"
                  loading={retry.isPending}
                  onPress={() =>
                    retry.mutate(String(event.id), {
                      onError: (err) => setError(err instanceof ApiError ? err.message : 'Retry failed.'),
                    })
                  }
                >
                  Retry
                </Button>
              </View>
              <UText variant="caption">
                {event.createdAt ? formatDateTime(String(event.createdAt)) : ''}
                {event.status ? ` · ${String(event.status)}` : ''}
              </UText>
            </View>
          ))}
        </SectionCard>

        {(courier.data?.demoParcels ?? []).length > 0 && (
          <SectionCard title="Demo parcels awaiting events">
            {(courier.data?.demoParcels ?? []).slice(0, 5).map((parcel) => (
              <View key={String(parcel.id)} className="flex-row justify-between gap-2 py-1">
                <UText variant="caption">{String(parcel.trackingCode ?? parcel.id)}</UText>
                <UText variant="caption">{String(parcel.status ?? '')}</UText>
              </View>
            ))}
          </SectionCard>
        )}
      </ScrollView>
    </View>
  );
}
