'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { FlaskConical, Save, Trash2, Webhook } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { clearCourierAccountAction, saveCourierAccountAction } from '@/features/courier/actions';

type ProviderInfo = {
  id: string;
  name: string;
  docsUrl: string | null;
  description: string;
  credentialFields: Array<{ key: 'apiKey' | 'secretKey' | 'baseUrl'; label: string; hint?: string; secret?: boolean }>;
};

type AccountView = {
  provider: string;
  isActive: boolean;
  isDefault: boolean;
  apiKey: string | null;
  secretKey: string | null;
  baseUrl: string | null;
  webhookUrl: string | null;
  webhookSecret: string | null;
  paymentApiPath: string | null;
} | null;

type ProviderState = { provider: ProviderInfo; account: AccountView; configured: boolean; effective: boolean };

/**
 * Courier account settings.
 *
 * A provider is used when it is active *and* fully configured. If nothing real is
 * configured, development builds fall back to the demo simulator — the banner at
 * the top always says which courier an order will actually use, so it is never a
 * guess.
 */
export function CourierSettings({
  providers,
  effective,
  demoAllowed,
  webhookPath,
  demoWebhookSecret,
}: {
  providers: ProviderState[];
  effective: { provider: string; name: string; source: string } | null;
  demoAllowed: boolean;
  webhookPath: string;
  demoWebhookSecret: string | null;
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
                Orders will be booked with <strong>{effective.name}</strong>
                {effective.source === 'demo' ? ' — the demo simulator, because no live courier is configured.' : '.'}
              </p>
            ) : (
              <p>No courier is configured and the demo simulator is disabled, so booking an order will be refused.</p>
            )}
            {needsSetup ? (
              <p className="text-xs text-muted-foreground">
                Add Steadfast credentials below to go live. While they are missing, orders fall back to the demo courier
                {demoAllowed ? '' : ' (and would do so only in development)'}.
              </p>
            ) : null}
            <p className="font-mono text-[11px] text-muted-foreground">Webhook endpoint: {webhookPath}/&lt;provider&gt;</p>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {providers.map((state) => (
          <ProviderCard key={state.provider.id} state={state} demoAllowed={demoAllowed} demoWebhookSecret={demoWebhookSecret} />
        ))}
      </div>
    </div>
  );
}

function ProviderCard({ state, demoAllowed, demoWebhookSecret }: { state: ProviderState; demoAllowed: boolean; demoWebhookSecret: string | null }) {
  const router = useRouter();
  const { provider, account } = state;
  const isDemo = provider.id === 'demo';
  const disabled = isDemo && !demoAllowed;
  const [isActive, setIsActive] = React.useState(account?.isActive ?? false);
  const [isDefault, setIsDefault] = React.useState(account?.isDefault ?? false);
  const [apiKey, setApiKey] = React.useState('');
  const [secretKey, setSecretKey] = React.useState('');
  const [baseUrl, setBaseUrl] = React.useState(account?.baseUrl ?? '');
  const [webhookSecret, setWebhookSecret] = React.useState('');
  const [paymentApiPath, setPaymentApiPath] = React.useState(account?.paymentApiPath ?? '');
  const [pending, startTransition] = React.useTransition();

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveCourierAccountAction({
        provider: provider.id as 'steadfast' | 'demo' | 'manual',
        isActive,
        isDefault,
        apiKey,
        secretKey,
        baseUrl,
        webhookUrl: account?.webhookUrl ?? null,
        webhookSecret,
        paymentApiPath: paymentApiPath.trim() || null,
      });
      if (result.ok) {
        toast.success(`${provider.name} settings saved.`);
        setApiKey('');
        setSecretKey('');
        setWebhookSecret('');
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const clear = () => {
    startTransition(async () => {
      const result = await clearCourierAccountAction({ provider: provider.id as 'steadfast' | 'demo' | 'manual' });
      if (result.ok) {
        toast.success(`${provider.name} account removed.`);
        setIsActive(false);
        setIsDefault(false);
        router.refresh();
      } else {
        toast.error(result.error);
      }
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
        </CardTitle>
        <CardDescription>{provider.description}</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-3">
          {provider.credentialFields.map((field) => (
            <div key={field.key} className="space-y-1.5">
              <Label htmlFor={`${provider.id}-${field.key}`} className="text-xs">
                {field.label}
              </Label>
              <Input
                id={`${provider.id}-${field.key}`}
                type={field.secret ? 'password' : 'text'}
                value={
                  field.key === 'apiKey' ? apiKey : field.key === 'secretKey' ? secretKey : baseUrl
                }
                onChange={(event) => {
                  if (field.key === 'apiKey') setApiKey(event.target.value);
                  else if (field.key === 'secretKey') setSecretKey(event.target.value);
                  else setBaseUrl(event.target.value);
                }}
                disabled={disabled || pending}
                placeholder={
                  field.key === 'apiKey'
                    ? (account?.apiKey ?? 'Paste the API key')
                    : field.key === 'secretKey'
                      ? (account?.secretKey ?? 'Paste the secret key')
                      : (field.hint ?? 'Optional')
                }
                autoComplete="off"
              />
              {field.hint ? <p className="text-[11px] text-muted-foreground">{field.hint}</p> : null}
            </div>
          ))}

          <div className="space-y-1.5">
            <Label htmlFor={`${provider.id}-webhook`} className="text-xs">
              Webhook secret
            </Label>
            <Input
              id={`${provider.id}-webhook`}
              type="password"
              value={webhookSecret}
              onChange={(event) => setWebhookSecret(event.target.value)}
              disabled={disabled || pending}
              placeholder={account?.webhookSecret ?? (isDemo ? 'Uses the built-in demo secret' : 'Shared secret the courier sends')}
              autoComplete="off"
            />
            <p className="text-[11px] text-muted-foreground">
              {isDemo
                ? 'The simulator signs events with this secret. The demo default is shown on the simulation panel below.'
                : 'Set the same value in the courier panel so webhook calls can be authenticated.'}
            </p>
          </div>

          {/* Spec 12.2: where this courier reports settlement payments. */}
          <div className="space-y-1.5 rounded-md border bg-muted/30 p-2">
            <Label htmlFor={`${provider.id}-payment-path`} className="text-xs">
              Courier payment API route
            </Label>
            <Input
              id={`${provider.id}-payment-path`}
              type="text"
              value={paymentApiPath}
              onChange={(event) => setPaymentApiPath(event.target.value)}
              disabled={disabled || pending}
              placeholder={isDemo ? '/payments (simulated)' : '/payments'}
              autoComplete="off"
            />
            <p className="text-[11px] text-muted-foreground">
              {isDemo
                ? 'The demo courier serves its payment batches from the built-in simulator; any path keeps that behaviour.'
                : 'Path, relative to the base URL above, that lists payment batches and serves one by id (for example /payments). Leave empty for the documented default.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-4 pt-1">
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={isActive} onCheckedChange={(checked) => setIsActive(checked === true)} disabled={disabled || pending} />
              Active
            </label>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={isDefault} onCheckedChange={(checked) => setIsDefault(checked === true)} disabled={disabled || pending} />
              Default courier for new bookings
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button type="submit" size="sm" loading={pending} disabled={disabled || pending}>
              <Save className="size-3.5" /> Save
            </Button>
            {account ? (
              <Button type="button" size="sm" variant="ghost" onClick={clear} disabled={pending}>
                <Trash2 className="size-3.5" /> Remove
              </Button>
            ) : null}
            {isDemo && demoWebhookSecret ? <span className="text-[11px] text-muted-foreground">Demo secret: <code>{demoWebhookSecret}</code></span> : null}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
