'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, BookOpen, FlaskConical, PlugZap, Save, Trash2, Webhook } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CopyButton } from '@/components/shared/copy-button';
import { FieldHelp } from '@/components/shared/form-field';
import { CourierWebhookGuide } from './courier-webhook-guide';
import { clearCourierAccountAction, saveCourierAccountAction, testCourierConnectionAction } from '@/features/courier/server/actions';
import { can } from '@/lib/auth/authorize';

type CredentialField = {
  key: string;
  label: string;
  hint?: string;
  placeholder?: string;
  secret?: boolean;
  required?: boolean;
  inputType?: 'text' | 'password' | 'url' | 'select';
  options?: Array<{ value: string; label: string }>;
  maxLength?: number;
};

type ProviderInfo = {
  id: string;
  name: string;
  docsUrl: string | null;
  description: string;
  credentialFields: CredentialField[];
  capabilities: string[];
};

type AccountView = {
  provider: string;
  isActive: boolean;
  isDefault: boolean;
  webhookUrl: string | null;
  fields: Record<string, string | null>;
} | null;

export type CourierWebhookEndpointInfo = {
  baseUrl: string | null;
  source: string | null;
  pathFor: Record<string, string>;
  warnings: string[];
};

type ProviderState = {
  provider: ProviderInfo;
  account: AccountView;
  configured: boolean;
  effective: boolean;
  isActive: boolean;
  isDefault: boolean;
  webhookConfigured: boolean;
  supportsPayments: boolean;
};

/** Provider-neutral settings for every adapter registered in code. */
export function CourierSettings({
  providers,
  effective,
  demoAllowed,
  webhook,
}: {
  providers: ProviderState[];
  effective: { provider: string; name: string; source: string } | null;
  demoAllowed: boolean;
  webhook: CourierWebhookEndpointInfo;
}) {
  const needsSetup = !effective || effective.source === 'demo';
  return (
    <div className="space-y-4">
      <Card className={needsSetup ? 'border-warning/40 bg-warning/5' : 'border-success/30 bg-success/5'}>
        <CardContent className="flex flex-wrap items-start gap-3 p-4 text-sm">
          <Webhook className="mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1 space-y-1">
            {effective ? (
              <p>
                New orders use <strong>{effective.name}</strong>
                {effective.source === 'demo' ? ' — the development simulator, because no live provider is configured.' : '.'}
              </p>
            ) : (
              <p>No courier is configured and the simulator is disabled, so booking an order will be refused.</p>
            )}
            {needsSetup ? (
              <p className="text-xs text-muted-foreground">
                Configure one or more registered providers below, then choose the default for new bookings.
                {demoAllowed ? ' Development builds can fall back to the simulator.' : ''}
              </p>
            ) : null}
            <p className="text-xs text-muted-foreground">
              Each provider card shows the exact address to register with that courier. It is built from the
              deployment&apos;s canonical public base URL, never from the address this page was opened with.
            </p>
          </div>
        </CardContent>
      </Card>

      {/* The address a provider must call is configuration, not something to guess. */}
      {webhook.warnings.length > 0 ? (
        <div className="space-y-1 rounded-xl border border-warning/40 bg-warning/10 px-4 py-3 text-sm">
          <p className="flex items-center gap-2 font-medium">
            <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden />
            Webhook address not ready
          </p>
          {webhook.warnings.map((warning) => (
            <p key={warning} className="text-xs text-muted-foreground">{warning}</p>
          ))}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        {providers.map((state) => (
          <ProviderCard key={state.provider.id} state={state} demoAllowed={demoAllowed} webhook={webhook} />
        ))}
      </div>
    </div>
  );
}

const CORE_FIELDS = new Set(['apiKey', 'secretKey', 'baseUrl', 'webhookSecret', 'paymentApiPath']);
const LEGACY_SECRET_FIELDS = new Set(['apiKey', 'secretKey', 'webhookSecret']);

function ProviderCard({
  state,
  demoAllowed,
  webhook,
}: {
  state: ProviderState;
  demoAllowed: boolean;
  webhook: CourierWebhookEndpointInfo;
}) {
  const router = useRouter();
  const [guideOpen, setGuideOpen] = React.useState(false);
  const { provider, account } = state;
  const isDemo = provider.id === 'demo';
  const disabled = isDemo && !demoAllowed;
  const canBook = provider.capabilities.includes('booking');
  const acceptsWebhooks = provider.capabilities.includes('webhooks');
  const webhookEndpoint = acceptsWebhooks && webhook.baseUrl
    ? `${webhook.baseUrl}${webhook.pathFor[provider.id] ?? `/api/courier/webhook/${provider.id}`}`
    : null;
  const [isActive, setIsActive] = React.useState(state.isActive);
  const [isDefault, setIsDefault] = React.useState(state.isDefault);
  const [fieldValues, setFieldValues] = React.useState<Record<string, string>>({});
  const [pending, startTransition] = React.useTransition();
  const [testing, setTesting] = React.useState(false);

  React.useEffect(() => {
    setIsActive(state.isActive);
    setIsDefault(state.isDefault);
    setFieldValues({});
  }, [state.isActive, state.isDefault, state.account]);

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    const entered = Object.fromEntries(provider.credentialFields.map((field) => [
      field.key,
      fieldValues[field.key] ?? (field.secret || LEGACY_SECRET_FIELDS.has(field.key) ? '' : account?.fields[field.key] ?? ''),
    ]));
    startTransition(async () => {
      const result = await saveCourierAccountAction({
        provider: provider.id,
        isActive,
        isDefault,
        apiKey: entered.apiKey,
        secretKey: entered.secretKey,
        baseUrl: entered.baseUrl,
        webhookSecret: entered.webhookSecret,
        paymentApiPath: entered.paymentApiPath,
        webhookUrl: account?.webhookUrl ?? null,
        providerFields: Object.fromEntries(Object.entries(entered).filter(([key]) => !CORE_FIELDS.has(key))),
      });
      if (result.ok) {
        toast.success(`${provider.name} settings saved.`);
        setFieldValues({});
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const clear = () => {
    startTransition(async () => {
      const result = await clearCourierAccountAction({ provider: provider.id });
      if (result.ok) {
        toast.success(`${provider.name} account removed.`);
        setIsActive(false);
        setIsDefault(false);
        setFieldValues({});
        router.refresh();
      } else {
        toast.error(result.error);
      }
    });
  };

  const testConnection = () => {
    setTesting(true);
    startTransition(async () => {
      const result = await testCourierConnectionAction({ provider: provider.id });
      if (result.ok) toast.success(result.data.message);
      else toast.error(result.error);
      setTesting(false);
      router.refresh();
    });
  };

  return (
    <Card className={state.effective ? 'border-primary/40' : undefined}>
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center gap-2 text-base">
          {isDemo ? <FlaskConical className="size-4" /> : null}
          {provider.name}
          {state.effective ? <Badge variant="success">In use</Badge> : null}
          {disabled ? <Badge variant="muted">Development only</Badge> : null}
          {account && !state.configured && isActive ? <Badge variant="warning">Incomplete</Badge> : null}
          {provider.capabilities.includes('webhooks') && !state.webhookConfigured ? <Badge variant="warning">Webhook not configured</Badge> : null}
        </CardTitle>
        <CardDescription>{provider.description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {acceptsWebhooks ? (
          <div className="space-y-2 rounded-lg border bg-muted/30 p-3">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Webhook endpoint</p>
            {webhookEndpoint ? (
              <p className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 break-all font-mono text-xs">{webhookEndpoint}</span>
                <CopyButton
                  value={webhookEndpoint}
                  label="Webhook endpoint"
                  srLabel={`Copy the ${provider.name} webhook endpoint`}
                  compact
                />
              </p>
            ) : (
              <p className="flex items-start gap-2 text-xs text-warning-foreground">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                No public base URL is configured. Set <code className="font-mono">PUBLIC_BASE_URL</code> before
                registering this address with the provider.
              </p>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={() => setGuideOpen(true)}>
                <BookOpen className="size-3.5" /> Webhook guide
              </Button>
              <span className="text-xs text-muted-foreground">
                Headers, retry rules, payload examples and the status table.
              </span>
            </div>
          </div>
        ) : null}

        <form onSubmit={save} className="space-y-3">
          {provider.credentialFields.map((field) => (
            <div key={field.key} className="space-y-1.5">
              <div className="flex items-center gap-1">
                <Label htmlFor={`${provider.id}-${field.key}`} className="text-xs leading-4">
                  {field.label}{field.required ? ' *' : ''}
                </Label>
                {field.hint ? <FieldHelp id={`${provider.id}-${field.key}-help`} label={field.label} description={field.hint} /> : null}
              </div>
              {field.inputType === 'select' && field.options ? (
                <Select
                  value={fieldValues[field.key] ?? account?.fields[field.key] ?? field.options[0]?.value ?? ''}
                  onValueChange={(value) => setFieldValues((current) => ({ ...current, [field.key]: value }))}
                  disabled={disabled || pending || testing}
                >
                  <SelectTrigger id={`${provider.id}-${field.key}`} className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {field.options.map((option) => (
                      <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <Input
                  id={`${provider.id}-${field.key}`}
                  type={field.secret || LEGACY_SECRET_FIELDS.has(field.key) ? 'password' : field.inputType ?? 'text'}
                  value={fieldValues[field.key] ?? (field.secret || LEGACY_SECRET_FIELDS.has(field.key) ? '' : account?.fields[field.key] ?? '')}
                  onChange={(event) => setFieldValues((current) => ({ ...current, [field.key]: event.target.value }))}
                  disabled={disabled || pending || testing}
                  placeholder={account?.fields[field.key] ?? field.placeholder ?? (field.secret ? 'Stored securely; leave blank to keep the current value' : field.hint ?? 'Optional')}
                  maxLength={field.maxLength}
                  autoComplete="off"
                />
              )}
            </div>
          ))}

          {state.supportsPayments ? (
            <div className="rounded-md border bg-muted/30 p-2 text-xs text-muted-foreground">
              This provider exposes payment statements to the existing reconciliation workflow.
            </div>
          ) : null}

          {!canBook ? <p className="text-xs text-muted-foreground">This provider cannot create courier bookings. Record external/manual parcels from the order instead.</p> : null}
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={isActive} onCheckedChange={(checked) => {
                const active = checked === true;
                setIsActive(active);
                if (!active) setIsDefault(false);
              }} disabled={disabled || pending || testing || !canBook} />
              Active
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={isDefault} onCheckedChange={(checked) => setIsDefault(checked === true)} disabled={disabled || pending || testing || !canBook || !isActive} />
              Default for new bookings
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button type="submit" size="sm" loading={pending && !testing} disabled={disabled || pending || testing}>
              <Save className="size-3.5" /> Save
            </Button>
            {provider.capabilities.includes('connectionTest') ? (
              <Button type="button" size="sm" variant="outline" onClick={testConnection} loading={testing} disabled={disabled || pending || testing || !state.configured}>
                <PlugZap className="size-3.5" /> Test connection
              </Button>
            ) : null}
            {account ? (
              <Button type="button" size="sm" variant="ghost" onClick={clear} disabled={pending || testing}>
                <Trash2 className="size-3.5" /> Remove
              </Button>
            ) : null}
          </div>
        </form>
      </CardContent>
      {acceptsWebhooks ? (
        <CourierWebhookGuide
          open={guideOpen}
          onOpenChange={setGuideOpen}
          providerId={provider.id}
          providerName={provider.name}
          endpointUrl={webhookEndpoint}
        />
      ) : null}
    </Card>
  );
}
