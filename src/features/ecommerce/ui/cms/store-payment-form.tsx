'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { testStoreBkashCredentialsAction, testStoreSslcommerzCredentialsAction, updateStorePaymentSettingsAction } from '@/features/ecommerce/server/cms-actions';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

export type StorePaymentSettingsViewModel = {
  storeId: string;
  storeName: string;
  storeCode: string;
  codEnabled: boolean;
  environment: 'SANDBOX' | 'PRODUCTION';
  bkash: { enabled: boolean; credentialsConfigured: boolean };
  sslcommerz: { enabled: boolean; credentialsConfigured: boolean };
  usedBySites: Array<{ id: string; name: string; slug: string }>;
};

/**
 * Store-scoped payment configuration editor (§10/§15). The STORE owns this
 * configuration; every Ecommerce site whose order-creation store is this
 * store inherits it. Credentials are encrypted server-side and never returned.
 */
export function StorePaymentSettingsForm({ settings, canManage }: { settings: StorePaymentSettingsViewModel; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [codEnabled, setCodEnabled] = React.useState(settings.codEnabled);
  const [environment, setEnvironment] = React.useState(settings.environment);
  const [bkashEnabled, setBkashEnabled] = React.useState(settings.bkash.enabled);
  const [appKey, setAppKey] = React.useState('');
  const [appSecret, setAppSecret] = React.useState('');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [clearBkash, setClearBkash] = React.useState(false);
  const [sslEnabled, setSslEnabled] = React.useState(settings.sslcommerz.enabled);
  const [sslStoreId, setSslStoreId] = React.useState('');
  const [sslStorePassword, setSslStorePassword] = React.useState('');
  const [clearSsl, setClearSsl] = React.useState(false);
  const [testMessage, setTestMessage] = React.useState('');

  const save = () => startTransition(async () => {
    const result = await updateStorePaymentSettingsAction({
      storeId: settings.storeId,
      codEnabled,
      environment,
      bkash: {
        enabled: bkashEnabled,
        ...(appKey.trim() ? { appKey: appKey.trim() } : {}),
        ...(appSecret ? { appSecret } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(password ? { password } : {}),
        ...(clearBkash ? { clearCredentials: true } : {}),
      },
      sslcommerz: {
        enabled: sslEnabled,
        ...(sslStoreId.trim() ? { storeId: sslStoreId.trim() } : {}),
        ...(sslStorePassword ? { storePassword: sslStorePassword } : {}),
        ...(clearSsl ? { clearCredentials: true } : {}),
      },
    });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setAppKey(''); setAppSecret(''); setUsername(''); setPassword(''); setClearBkash(false);
    setSslStoreId(''); setSslStorePassword(''); setClearSsl(false); setTestMessage('');
    toast.success('Store payment settings saved. Credentials remain encrypted and are never returned.');
    router.refresh();
  });

  const testBkash = () => startTransition(async () => {
    const result = await testStoreBkashCredentialsAction({ storeId: settings.storeId });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setTestMessage(result.data.message);
    toast.success('bKash credentials verified without creating a payment.');
  });

  const testSsl = () => startTransition(async () => {
    const result = await testStoreSslcommerzCredentialsAction({ storeId: settings.storeId });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setTestMessage(result.data.message);
    toast.success('SSLCommerz credentials checked without creating a payment.');
  });

  return <div className="space-y-4">
    <SectionCard title="Store-scoped payment methods" description={`These settings belong to ${settings.storeName} (${settings.storeCode}). Every Ecommerce site that uses this store as its order-creation store checks out with exactly these methods — resolved server-side.`}>
      {settings.usedBySites.length ? <p className="mb-3 rounded-lg bg-muted/50 p-3 text-xs text-muted-foreground">Used by: {settings.usedBySites.map((site, index) => <React.Fragment key={site.id}>{index > 0 ? ', ' : ''}<Link className="underline" href={`/cms/${site.id}`}>{site.name}</Link></React.Fragment>)}</p> : <p className="mb-3 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">No Ecommerce site currently uses this store for order creation.</p>}
      <div className="space-y-4">
        <label className="flex items-start gap-3 rounded-lg border p-3 text-sm"><input type="checkbox" checked={codEnabled} onChange={(event) => setCodEnabled(event.target.checked)} disabled={!canManage} className="mt-1" /><span><strong>Cash on delivery</strong><span className="mt-1 block text-xs text-muted-foreground">Independently configurable per store. Collections use BMS’s existing order accounting.</span></span></label>

        <div className="space-y-4 rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h3 className="font-semibold">bKash Tokenized Checkout</h3><p className="mt-1 text-xs text-muted-foreground">Server-initiated checkout with execute/query verification. Credentials and tokens are AES-256-GCM encrypted and never sent to a browser.</p></div>
            <Badge variant={settings.bkash.credentialsConfigured ? 'default' : 'secondary'}>{settings.bkash.credentialsConfigured ? 'Credentials saved' : 'Not configured'}</Badge>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bkashEnabled} onChange={(event) => setBkashEnabled(event.target.checked)} disabled={!canManage} />Enable bKash for this store</label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="store-bkash-app-key">App key</Label><Input id="store-bkash-app-key" autoComplete="off" value={appKey} onChange={(event) => setAppKey(event.target.value)} disabled={!canManage} placeholder={settings.bkash.credentialsConfigured ? 'Saved · enter a replacement only' : 'bKash app key'} maxLength={500} /></div>
            <div className="space-y-1"><Label htmlFor="store-bkash-app-secret">App secret</Label><Input id="store-bkash-app-secret" type="password" autoComplete="new-password" value={appSecret} onChange={(event) => setAppSecret(event.target.value)} disabled={!canManage} maxLength={2000} /></div>
            <div className="space-y-1"><Label htmlFor="store-bkash-username">Merchant username</Label><Input id="store-bkash-username" autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} disabled={!canManage} maxLength={500} /></div>
            <div className="space-y-1"><Label htmlFor="store-bkash-password">Merchant password</Label><Input id="store-bkash-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} disabled={!canManage} maxLength={2000} /></div>
          </div>
          {settings.bkash.credentialsConfigured && canManage ? <label className="flex items-center gap-2 text-xs text-destructive"><input type="checkbox" checked={clearBkash} onChange={(event) => { setClearBkash(event.target.checked); if (event.target.checked) setBkashEnabled(false); }} />Clear saved bKash credentials</label> : null}
          {canManage ? <Button type="button" variant="outline" size="sm" onClick={testBkash} disabled={pending || !settings.bkash.credentialsConfigured || clearBkash}>Verify bKash credentials</Button> : null}
        </div>

        <div className="space-y-4 rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><h3 className="font-semibold">SSLCommerz</h3><p className="mt-1 text-xs text-muted-foreground">Hosted checkout for cards and mobile banking. Every completion is re-validated with SSLCommerz’s validation API server-side — browser redirects are never accepted as payment proof.</p></div>
            <Badge variant={settings.sslcommerz.credentialsConfigured ? 'default' : 'secondary'}>{settings.sslcommerz.credentialsConfigured ? 'Credentials saved' : 'Not configured'}</Badge>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={sslEnabled} onChange={(event) => setSslEnabled(event.target.checked)} disabled={!canManage} />Enable SSLCommerz for this store</label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="store-sslcz-store-id">Store ID</Label><Input id="store-sslcz-store-id" autoComplete="off" value={sslStoreId} onChange={(event) => setSslStoreId(event.target.value)} disabled={!canManage} placeholder={settings.sslcommerz.credentialsConfigured ? 'Saved · enter a replacement only' : 'SSLCommerz store ID'} maxLength={500} /></div>
            <div className="space-y-1"><Label htmlFor="store-sslcz-store-pass">Store password</Label><Input id="store-sslcz-store-pass" type="password" autoComplete="new-password" value={sslStorePassword} onChange={(event) => setSslStorePassword(event.target.value)} disabled={!canManage} maxLength={2000} /></div>
          </div>
          {settings.sslcommerz.credentialsConfigured && canManage ? <label className="flex items-center gap-2 text-xs text-destructive"><input type="checkbox" checked={clearSsl} onChange={(event) => { setClearSsl(event.target.checked); if (event.target.checked) setSslEnabled(false); }} />Clear saved SSLCommerz credentials</label> : null}
          {canManage ? <Button type="button" variant="outline" size="sm" onClick={testSsl} disabled={pending || !settings.sslcommerz.credentialsConfigured || clearSsl}>Check SSLCommerz credentials</Button> : null}
        </div>

        <div className="space-y-1 sm:max-w-xs">
          <Label htmlFor="store-payment-environment">Environment</Label>
          <select id="store-payment-environment" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={environment} onChange={(event) => setEnvironment(event.target.value as 'SANDBOX' | 'PRODUCTION')} disabled={!canManage}>
            <option value="SANDBOX">Sandbox</option>
            <option value="PRODUCTION">Production</option>
          </select>
          <p className="text-xs text-muted-foreground">Use sandbox credentials against the providers’ sandbox hosts. Production requires live merchant credentials; this application cannot verify merchant approval.</p>
        </div>

        {canManage ? <Button type="button" onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save store payment settings'}</Button> : null}
        {testMessage ? <p className="rounded-md border border-emerald-600/30 bg-emerald-600/5 p-3 text-sm" role="status">{testMessage}</p> : null}
      </div>
    </SectionCard>
    <SectionCard title="Payment safety">
      <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
        <li>Checkout initiation happens only on the server; browsers never receive gateway credentials.</li>
        <li>bKash settles only from a server-verified execute/query response; SSLCommerz only from a server-side validation API result matching the stored invoice, BDT amount and transaction. Browser redirect parameters alone never mark an order paid.</li>
        <li>Payment records and order collections flow through the existing BMS accounting — there is no parallel ledger.</li>
        <li>COD is configured independently and uses the existing order, reservation and courier policies.</li>
      </ul>
    </SectionCard>
  </div>;
}
