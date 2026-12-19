'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Copy } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { correctEcommerceOrderSiteAttributionAction, issueEcommerceFeedTokenAction, previewEcommerceDeliveryRatesAction, testEcommerceBkashCredentialsAction, updateEcommercePaymentSettingsAction, updateEcommerceProductsAction, updateEcommerceSiteAction, updateEcommerceStoresAction } from '@/features/ecommerce/server/actions';
import type { StoreOption, SiteStore, ProductOption, Credential, EcommerceDeliveryPreview, EcommerceDeliveryTemplateInput, SiteDetail } from '@/features/ecommerce/ui/components/admin-shared';
import { actionError, parseDeliveryRulesJson, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

/** Site settings forms: payments, delivery, attribution, config, stores, catalog. */
type PaymentSettings = {
  siteId: string;
  codEnabled: boolean;
  bkash: {
    enabled: boolean;
    environment: 'SANDBOX' | 'PRODUCTION';
    credentialsConfigured: boolean;
    appKeyConfigured: boolean;
    appSecretConfigured: boolean;
    usernameConfigured: boolean;
    passwordConfigured: boolean;
  };
};

export function EcommercePaymentSettingsForm({ settings }: { settings: PaymentSettings }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [codEnabled, setCodEnabled] = React.useState(settings.codEnabled);
  const [bkashEnabled, setBkashEnabled] = React.useState(settings.bkash.enabled);
  const [environment, setEnvironment] = React.useState(settings.bkash.environment);
  const [appKey, setAppKey] = React.useState('');
  const [appSecret, setAppSecret] = React.useState('');
  const [username, setUsername] = React.useState('');
  const [password, setPassword] = React.useState('');
  const [clearCredentials, setClearCredentials] = React.useState(false);
  const [testMessage, setTestMessage] = React.useState('');

  const save = () => startTransition(async () => {
    const result = await updateEcommercePaymentSettingsAction({
      siteId: settings.siteId,
      codEnabled,
      bkash: {
        enabled: bkashEnabled,
        environment,
        ...(appKey.trim() ? { appKey: appKey.trim() } : {}),
        ...(appSecret ? { appSecret } : {}),
        ...(username.trim() ? { username: username.trim() } : {}),
        ...(password ? { password } : {}),
        ...(clearCredentials ? { clearCredentials: true } : {}),
      },
    });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setAppKey(''); setAppSecret(''); setUsername(''); setPassword(''); setClearCredentials(false); setTestMessage('');
    toast.success('Site payment settings saved. Credentials remain encrypted and are never returned.');
    router.refresh();
  });

  const testCredentials = () => startTransition(async () => {
    const result = await testEcommerceBkashCredentialsAction({ siteId: settings.siteId });
    if (!result.ok) { toast.error(actionError(result)); setTestMessage(''); return; }
    setTestMessage(result.data.message);
    toast.success('bKash credentials verified without creating a payment.');
  });

  return <div className="space-y-4">
    <SectionCard title="Payment methods" description="COD and bKash are configured independently for this site. No other payment provider is presented as operational.">
      <div className="space-y-4">
        <label className="flex items-start gap-3 rounded-lg border p-3 text-sm"><input type="checkbox" checked={codEnabled} onChange={(event) => setCodEnabled(event.target.checked)} className="mt-1" /><span><strong>Cash on delivery</strong><span className="mt-1 block text-xs text-muted-foreground">Uses BMS’s existing order, collection, reservation, courier and lifecycle policies.</span></span></label>
        <div className="space-y-4 rounded-lg border p-4">
          <div className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="font-semibold">bKash Tokenized Checkout</h3><p className="mt-1 text-xs text-muted-foreground">Redirect-based checkout. Credentials and cached tokens are AES-256-GCM encrypted on the server and never sent to the browser.</p></div><Badge variant={settings.bkash.credentialsConfigured ? 'default' : 'secondary'}>{settings.bkash.credentialsConfigured ? 'Credentials saved' : 'Not configured'}</Badge></div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={bkashEnabled} onChange={(event) => setBkashEnabled(event.target.checked)} />Enable bKash checkout</label>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="bkash-environment">Environment</Label><select id="bkash-environment" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={environment} onChange={(event) => setEnvironment(event.target.value as 'SANDBOX' | 'PRODUCTION')}><option value="SANDBOX">Sandbox</option><option value="PRODUCTION">Production</option></select><p className="text-xs text-muted-foreground">Production requires merchant onboarding and production credentials. This application cannot verify merchant approval.</p></div>
            <div className="rounded-lg bg-muted/50 p-3 text-xs"><strong>Credential status</strong><ul className="mt-2 space-y-1 text-muted-foreground"><li>App key: {settings.bkash.appKeyConfigured ? 'saved' : 'missing'}</li><li>App secret: {settings.bkash.appSecretConfigured ? 'saved' : 'missing'}</li><li>Username: {settings.bkash.usernameConfigured ? 'saved' : 'missing'}</li><li>Password: {settings.bkash.passwordConfigured ? 'saved' : 'missing'}</li></ul></div>
            <div className="space-y-1"><Label htmlFor="bkash-app-key">App key</Label><Input id="bkash-app-key" autoComplete="off" value={appKey} onChange={(event) => setAppKey(event.target.value)} placeholder={settings.bkash.appKeyConfigured ? 'Saved · enter a replacement only' : 'bKash app key'} maxLength={500} /></div>
            <div className="space-y-1"><Label htmlFor="bkash-app-secret">App secret</Label><Input id="bkash-app-secret" type="password" autoComplete="new-password" value={appSecret} onChange={(event) => setAppSecret(event.target.value)} placeholder={settings.bkash.appSecretConfigured ? 'Saved · enter a replacement only' : 'bKash app secret'} maxLength={2000} /></div>
            <div className="space-y-1"><Label htmlFor="bkash-username">Merchant username</Label><Input id="bkash-username" autoComplete="off" value={username} onChange={(event) => setUsername(event.target.value)} placeholder={settings.bkash.usernameConfigured ? 'Saved · enter a replacement only' : 'bKash merchant username'} maxLength={500} /></div>
            <div className="space-y-1"><Label htmlFor="bkash-password">Merchant password</Label><Input id="bkash-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} placeholder={settings.bkash.passwordConfigured ? 'Saved · enter a replacement only' : 'bKash merchant password'} maxLength={2000} /></div>
          </div>
          {settings.bkash.credentialsConfigured ? <label className="flex items-center gap-2 text-xs text-destructive"><input type="checkbox" checked={clearCredentials} onChange={(event) => { setClearCredentials(event.target.checked); if (event.target.checked) setBkashEnabled(false); }} />Clear all saved bKash credentials and cached tokens</label> : null}
          <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={testCredentials} disabled={pending || !settings.bkash.credentialsConfigured || clearCredentials}>{pending ? 'Working…' : 'Verify credentials'}</Button><Button type="button" onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save payment settings'}</Button></div>
          {testMessage ? <p className="rounded-md border border-emerald-600/30 bg-emerald-600/5 p-3 text-sm" role="status">{testMessage}</p> : null}
        </div>
      </div>
    </SectionCard>
    <SectionCard title="Verification and payment safety">
      <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground"><li>Only a server-verified bKash Execute/Query response with matching payment ID, invoice, BDT amount and completed transaction status marks an order paid.</li><li>Timeouts and incomplete callbacks remain pending or require review; the system does not blindly create a second provider payment.</li><li>Credential verification performs a bKash token grant/refresh only. It does not create a payment or charge a customer.</li><li>Refunds, other providers, production merchant onboarding, and live provider certification are not implemented here.</li></ul>
    </SectionCard>
  </div>;
}

export function EcommerceDeliverySettingsForm({ site }: { site: SiteDetail }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const config = site.configuration;
  const rules = config?.shippingRules && typeof config.shippingRules === 'object' && !Array.isArray(config.shippingRules)
    ? config.shippingRules as {
      defaultCharge?: string | number;
      districtCharges?: Record<string, string | number>;
      deliveryChargeTemplates?: EcommerceDeliveryTemplateInput[];
      freeShippingThreshold?: string | number | null;
    }
    : {};
  const [defaultCharge, setDefaultCharge] = React.useState(String(rules.defaultCharge ?? config?.defaultDeliveryCharge ?? '0.00'));
  const [freeThreshold, setFreeThreshold] = React.useState(String(rules.freeShippingThreshold ?? config?.freeShippingThreshold ?? ''));
  const [districtCharges, setDistrictCharges] = React.useState(JSON.stringify(rules.districtCharges ?? {}, null, 2));
  const [templatesJson, setTemplatesJson] = React.useState(JSON.stringify(rules.deliveryChargeTemplates ?? [], null, 2));
  const [previewSubtotal, setPreviewSubtotal] = React.useState('1000.00');
  const [preview, setPreview] = React.useState<EcommerceDeliveryPreview | null>(null);
  const previewRates = () => {
    const parsed = parseDeliveryRulesJson(districtCharges, templatesJson);
    if (!parsed) return;
    startTransition(async () => {
      const result = await previewEcommerceDeliveryRatesAction({
        defaultDeliveryCharge: defaultCharge,
        freeShippingThreshold: freeThreshold || null,
        shippingRules: { defaultCharge, ...parsed, freeShippingThreshold: freeThreshold || null },
        subtotal: previewSubtotal,
      });
      if (!result.ok) { toast.error(actionError(result)); return; }
      setPreview(result.data);
    });
  };
  const save = () => {
    const parsed = parseDeliveryRulesJson(districtCharges, templatesJson);
    if (!parsed) return;
    startTransition(async () => {
      const result = await updateEcommerceSiteAction({
        siteId: site.id,
        defaultDeliveryCharge: defaultCharge,
        freeShippingThreshold: freeThreshold || null,
        shippingRules: { defaultCharge, ...parsed, freeShippingThreshold: freeThreshold || null },
      });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Site delivery rules saved. Checkout charges remain server-calculated.');
      router.refresh();
    });
  };
  return <SectionCard title="Bangladesh district delivery rules" description="Rates belong to this storefront. The client cannot submit a trusted delivery price; quotes and final order totals are calculated by the server.">
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1"><Label htmlFor="delivery-default-charge">Default delivery charge (BDT)</Label><Input id="delivery-default-charge" inputMode="decimal" value={defaultCharge} onChange={(event) => { setDefaultCharge(event.target.value); setPreview(null); }} /></div>
      <div className="space-y-1"><Label htmlFor="delivery-free-threshold">Free delivery from subtotal (optional, BDT)</Label><Input id="delivery-free-threshold" inputMode="decimal" value={freeThreshold} onChange={(event) => { setFreeThreshold(event.target.value); setPreview(null); }} /></div>
      <div className="space-y-1 sm:col-span-2"><Label htmlFor="delivery-district-charges">Legacy district-specific charges (JSON)</Label><Textarea id="delivery-district-charges" rows={6} spellCheck={false} className="font-mono text-xs" value={districtCharges} onChange={(event) => { setDistrictCharges(event.target.value); setPreview(null); }} placeholder={'{\n  "Dhaka": "80.00",\n  "Chattogram": "120.00"\n}'} /><p className="text-xs text-muted-foreground">These existing per-district rates apply only when no priority templates are configured. Use official district names; unknown districts and negative amounts are rejected.</p></div>
      <div className="space-y-1 sm:col-span-2"><Label htmlFor="delivery-priority-templates">Priority delivery-charge templates (JSON)</Label><Textarea id="delivery-priority-templates" rows={9} spellCheck={false} className="font-mono text-xs" value={templatesJson} onChange={(event) => { setTemplatesJson(event.target.value); setPreview(null); }} placeholder={'[\n  {\n    "name": "Dhaka Metro",\n    "priority": 100,\n    "districts": ["Dhaka", "Gazipur"],\n    "deliveryCharge": "60.00"\n  },\n  {\n    "name": "Outer Dhaka",\n    "priority": 50,\n    "districts": ["Narayanganj"],\n    "deliveryCharge": "90.00"\n  }\n]'} /><p className="text-xs text-muted-foreground">Higher numbers are checked first. Priorities and names must be unique; a district matching multiple templates uses the highest priority. When templates are configured, an unmatched district uses the default charge. The legacy map above applies only with an empty template list.</p></div>
      <div className="flex flex-wrap items-end gap-2 sm:col-span-2">
        <div className="w-full space-y-1 sm:max-w-xs"><Label htmlFor="delivery-preview-subtotal">Preview subtotal (BDT)</Label><Input id="delivery-preview-subtotal" inputMode="decimal" value={previewSubtotal} onChange={(event) => { setPreviewSubtotal(event.target.value); setPreview(null); }} /></div>
        <Button type="button" variant="outline" onClick={previewRates} disabled={pending}>{pending ? 'Working…' : 'Preview all district rates'}</Button>
        <Button type="button" onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save delivery rules'}</Button>
      </div>
      {preview ? <div className="space-y-2 sm:col-span-2">
        <p className="text-xs text-muted-foreground">Effective charges at a BDT {preview.subtotal} subtotal. This is a preview only; checkout recalculates from the saved server settings.</p>
        <div className="max-h-80 overflow-auto rounded-lg border">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-muted"><tr><th className="p-2">District</th><th className="p-2">Delivery charge</th><th className="p-2">Applied rule</th></tr></thead>
            <tbody>{preview.rates.map((rate) => <tr key={rate.district} className="border-t"><td className="p-2">{rate.district}</td><td className="p-2">{preview.currency} {rate.deliveryCharge}</td><td className="p-2">{rate.rateSource === 'FREE_SHIPPING_THRESHOLD' ? 'Free-shipping threshold' : rate.rateSource === 'TEMPLATE_RATE' ? `Template: ${rate.templateName} (priority ${rate.templatePriority})` : rate.rateSource === 'DISTRICT_RATE' ? 'Legacy district rate' : 'Default rate'}</td></tr>)}</tbody>
          </table>
        </div>
      </div> : null}
    </div>
  </SectionCard>;
}

export function EcommerceAttributionCorrectionForm({ sites }: { sites: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [orderId, setOrderId] = React.useState('');
  const [targetSiteId, setTargetSiteId] = React.useState('');
  const [reason, setReason] = React.useState('');
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!window.confirm('Correct this Ecommerce order’s site attribution? The change is audited and some linked records make an order ineligible.')) return;
    startTransition(async () => {
      const result = await correctEcommerceOrderSiteAttributionAction({ orderId, targetSiteId, reason });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(`Order ${result.data.orderCode} was re-attributed and the correction was audited.`);
      setOrderId(''); setReason('');
      router.refresh();
    });
  };
  return <div className="space-y-4">
    <SectionCard title="Authorized site attribution correction" description="Attribution is immutable through normal storefront requests. Only administrators with the correction permission may move an eligible order, and every change records the source, target, actor and reason.">
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="attribution-order-id">Internal order ID</Label><Input id="attribution-order-id" value={orderId} onChange={(event) => setOrderId(event.target.value)} required maxLength={60} /></div>
        <div className="space-y-1"><Label htmlFor="attribution-target-site">Target site</Label><select id="attribution-target-site" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={targetSiteId} onChange={(event) => setTargetSiteId(event.target.value)} required><option value="">Choose target site</option>{sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></div>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="attribution-reason">Correction reason</Label><Textarea id="attribution-reason" value={reason} onChange={(event) => setReason(event.target.value)} required minLength={10} maxLength={500} rows={3} /></div>
        <div className="sm:col-span-2"><Button type="submit" disabled={pending || !orderId.trim() || !targetSiteId || reason.trim().length < 10}>{pending ? 'Correcting…' : 'Correct site attribution'}</Button></div>
      </form>
    </SectionCard>
    <SectionCard title="Eligibility and customer isolation"><ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground"><li>Corrections are blocked after a payment attempt or tracking delivery record exists, to avoid changing payment or event ownership.</li><li>If the order belongs to a customer account, the same canonical Customer must already have a target-site account association. Phone numbers alone are never used to merge customers.</li><li>Conflicting external order references or idempotency keys are rejected; inventory, reservations, order lifecycle, and the core Order record are not recreated or changed.</li></ul></SectionCard>
  </div>;
}

export function EcommerceConfigForm({ site }: { site: SiteDetail }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const config = site.configuration;
  const [name, setName] = React.useState(site.name);
  const [baseUrl, setBaseUrl] = React.useState(site.publicBaseUrl ?? '');
  const [isActive, setIsActive] = React.useState(site.isActive);
  const [orderStoreId, setOrderStoreId] = React.useState(config?.orderStoreId ?? '');
  const [allowLowStockOrders, setAllowLowStockOrders] = React.useState(config?.allowLowStockOrders ?? true);
  const [codEnabled, setCodEnabled] = React.useState(config?.codEnabled ?? true);
  const [guestCheckoutEnabled, setGuestCheckoutEnabled] = React.useState(config?.guestCheckoutEnabled ?? true);
  const [catalogMode, setCatalogMode] = React.useState(config?.catalogMode ?? 'ALL_ACTIVE');
  const [metaFeedEnabled, setMetaFeedEnabled] = React.useState(config?.metaFeedEnabled ?? false);
  const [metaFeedTitle, setMetaFeedTitle] = React.useState(config?.metaFeedTitle ?? '');
  const [metaFeedDescription, setMetaFeedDescription] = React.useState(config?.metaFeedDescription ?? '');
  const [trackingWebhookUrl, setTrackingWebhookUrl] = React.useState(config?.trackingWebhookUrl ?? '');
  const [trackingWebhookSecret, setTrackingWebhookSecret] = React.useState('');
  const [clearTrackingSecret, setClearTrackingSecret] = React.useState(false);

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const payload = {
        siteId: site.id, name, publicBaseUrl: baseUrl || null, isActive,
        orderStoreId: orderStoreId || null, allowLowStockOrders, currency: 'BDT', codEnabled, guestCheckoutEnabled,
        catalogMode, metaFeedEnabled,
        metaFeedTitle: metaFeedTitle || null, metaFeedDescription: metaFeedDescription || null,
        trackingWebhookUrl: trackingWebhookUrl || null,
        ...(trackingWebhookSecret ? { trackingWebhookSecret } : clearTrackingSecret ? { trackingWebhookSecret: '' } : {}),
      };
      const result = await updateEcommerceSiteAction(payload);
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Ecommerce site configuration saved.');
      setTrackingWebhookSecret('');
      setClearTrackingSecret(false);
      router.refresh();
    });
  };

  return <form onSubmit={save} className="space-y-4">
    <SectionCard title="Site identity" description="Each site has its own isolated API credential set and storefront configuration.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="ecommerce-name">Site name</Label><Input id="ecommerce-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={150} required /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-url">Public base URL</Label><Input id="ecommerce-url" type="url" value={baseUrl} onChange={(event) => setBaseUrl(event.target.value)} placeholder="https://shop.example.com" /><p className="text-xs text-muted-foreground">HTTPS required. Needed to create Meta feed product links.</p></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-currency">Currency</Label><Input id="ecommerce-currency" value="BDT" readOnly disabled /><p className="text-xs text-muted-foreground">BMS catalogue prices and order invoices are denominated in BDT.</p></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isActive} onChange={(event) => setIsActive(event.target.checked)} />Site active</label>
      </div>
    </SectionCard>
    <SectionCard title="Storefront and order policy" description="Order placement continues to use the established BMS store, inventory and order lifecycle. Configure district rates on the dedicated Delivery page.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="ecommerce-order-store">Order-creation store</Label><select id="ecommerce-order-store" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={orderStoreId} onChange={(event) => setOrderStoreId(event.target.value)}><option value="">Not configured — orders are blocked</option>{site.stores.filter((store) => store.isActive).map((store) => <option key={store.storeId} value={store.storeId}>{store.name} ({store.code})</option>)}</select><p className="text-xs text-muted-foreground">Exactly one associated store is used for every new order. Existing orders are unchanged.</p></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-catalog-mode">Catalogue mode</Label><select id="ecommerce-catalog-mode" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={catalogMode} onChange={(event) => setCatalogMode(event.target.value as 'ALL_ACTIVE' | 'SELECTED')}><option value="ALL_ACTIVE">All active products (with site exclusions)</option><option value="SELECTED">Only selected products</option></select></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={codEnabled} onChange={(event) => setCodEnabled(event.target.checked)} />Cash on delivery enabled</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={guestCheckoutEnabled} onChange={(event) => setGuestCheckoutEnabled(event.target.checked)} />Guest checkout enabled</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowLowStockOrders} onChange={(event) => setAllowLowStockOrders(event.target.checked)} />Allow orders below aggregate Available stock</label>
      </div>
    </SectionCard>
    <SectionCard title="Meta product feed" description="The feed emits a Meta Commerce-compatible CSV. Generate a dedicated one-time feed token below; its URL is a secret.">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={metaFeedEnabled} onChange={(event) => setMetaFeedEnabled(event.target.checked)} />Enable Meta CSV feed</label>
        <div className="space-y-1"><Label htmlFor="meta-feed-title">Feed label (admin reference)</Label><Input id="meta-feed-title" value={metaFeedTitle} onChange={(event) => setMetaFeedTitle(event.target.value)} maxLength={150} /></div>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="meta-feed-description">Description (admin reference)</Label><Input id="meta-feed-description" value={metaFeedDescription} onChange={(event) => setMetaFeedDescription(event.target.value)} maxLength={500} /></div>
      </div>
      <EcommerceFeedTokenControl siteId={site.id} configured={config?.metaFeedTokenConfigured ?? false} />
    </SectionCard>
    <SectionCard title="Tracking webhook" description={config?.trackingWebhookSecretConfigured ? 'A secret is stored encrypted. The endpoint must use public HTTPS on port 443. Leave the password field blank to keep it.' : 'Optional public HTTPS endpoint on port 443 for order status events. Secrets are encrypted and never returned.'}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="tracking-webhook-url">Webhook URL</Label><Input id="tracking-webhook-url" type="url" value={trackingWebhookUrl} onChange={(event) => setTrackingWebhookUrl(event.target.value)} placeholder="https://integration.example.com/bms/tracking" /></div>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="tracking-webhook-secret">Webhook bearer secret (optional)</Label><Input id="tracking-webhook-secret" type="password" autoComplete="new-password" value={trackingWebhookSecret} onChange={(event) => setTrackingWebhookSecret(event.target.value)} maxLength={2000} /></div>
        {config?.trackingWebhookSecretConfigured ? <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" checked={clearTrackingSecret} onChange={(event) => setClearTrackingSecret(event.target.checked)} />Clear the stored secret</label> : null}
      </div>
    </SectionCard>
    <div className="flex flex-wrap gap-2"><Button type="submit" disabled={pending}>{pending ? 'Saving…' : 'Save configuration'}</Button><span className="self-center text-xs text-muted-foreground">Available stores are managed separately in Stores.</span></div>
  </form>;
}

function EcommerceFeedTokenControl({ siteId, configured }: { siteId: string; configured: boolean }) {
  const [pending, startTransition] = React.useTransition();
  const [hasToken, setHasToken] = React.useState(configured);
  const [issued, setIssued] = React.useState<{ token: string; feedPath: string } | null>(null);
  const rotate = () => {
    if (hasToken && !window.confirm('Rotate the Meta feed token? The existing feed URL will stop working immediately.')) return;
    startTransition(async () => {
      const result = await issueEcommerceFeedTokenAction({ siteId });
      if (!result.ok) { toast.error(actionError(result)); return; }
      setHasToken(true);
      setIssued({ token: result.data.token, feedPath: result.data.feedPath });
      toast.success('Feed token created. Copy it now; it cannot be retrieved later.');
    });
  };
  const copy = async () => {
    if (!issued) return;
    await navigator.clipboard.writeText(new URL(issued.feedPath, window.location.origin).toString());
    toast.success('Feed URL copied.');
  };
  return <div className="mt-3 space-y-2 rounded-lg border p-3">
    <p className="text-xs text-muted-foreground">Meta catalog crawlers use a separate feed token instead of a site API key. Store it in your feed manager; it is shown once and only its hash is kept.</p>
    <Button type="button" variant="outline" onClick={rotate} disabled={pending}>{pending ? 'Generating…' : hasToken ? 'Rotate feed token' : 'Generate feed token'}</Button>
    {issued ? <div className="space-y-2"><Textarea aria-label="New Meta feed URL" value={issued.feedPath} readOnly rows={2} className="font-mono text-xs" /><Button type="button" size="sm" variant="outline" onClick={copy}><Copy className="mr-2 size-4" />Copy full feed URL</Button></div> : null}
  </div>;
}

export function EcommerceStoresForm({ siteId, stores, options }: { siteId: string; stores: SiteStore[]; options: StoreOption[] }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [selection, setSelection] = React.useState<Record<string, boolean>>(() => Object.fromEntries(options.map((store) => [store.id, stores.some((entry) => entry.storeId === store.id)])));
  const save = () => startTransition(async () => {
    const payload = options.filter((store) => selection[store.id]).map((store) => ({ storeId: store.id }));
    const result = await updateEcommerceStoresAction({ siteId, stores: payload });
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success('Availability stores saved. Existing orders are unchanged.');
    router.refresh();
  });
  return <SectionCard title="Availability stores" description="Available stock is summed across every active associated store. No store-wise quantities or identities are sent to storefront clients. Choose the single order-creation store in Configuration.">
    {options.length ? <div className="space-y-2">
      {options.map((store) => {
        const selected = selection[store.id] ?? false;
        const isOrderStore = stores.some((entry) => entry.storeId === store.id && entry.isOrderStore);
        return <label key={store.id} className="flex items-center gap-2 rounded-lg border p-3 text-sm font-medium">
          <input type="checkbox" checked={selected} disabled={isOrderStore} onChange={(event) => setSelection((current) => ({ ...current, [store.id]: event.target.checked }))} />
          <span>{store.name}</span><Badge variant="outline">{store.code} · {store.type}</Badge>
          {isOrderStore ? <Badge>Order-creation store</Badge> : null}
        </label>;
      })}
      <Button onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save availability stores'}</Button>
    </div> : <p className="text-sm text-muted-foreground">No active stores are available. Activate a store first.</p>}
  </SectionCard>;
}

export function EcommerceCatalogForm({ siteId, products, catalogMode }: { siteId: string; products: ProductOption[]; catalogMode: 'ALL_ACTIVE' | 'SELECTED' }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [query, setQuery] = React.useState('');
  const [published, setPublished] = React.useState<Record<string, boolean>>(() => Object.fromEntries(products.map((product) => [product.id, product.isPublished])));
  const visible = products.filter((product) => `${product.title} ${product.baseSku} ${product.category.name}`.toLowerCase().includes(query.toLowerCase()));
  const save = () => startTransition(async () => {
    const result = await updateEcommerceProductsAction({ siteId, products: products.map((product) => ({ productId: product.id, isPublished: Boolean(published[product.id]) })) });
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success('Site catalogue selection saved.');
    router.refresh();
  });
  return <SectionCard title="Catalogue visibility" description={catalogMode === 'SELECTED' ? 'Only checked products are published to this site.' : 'All active products are published unless explicitly unchecked here.'}>
    <div className="mb-3 flex flex-wrap gap-2"><Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Filter products by title, SKU or category" className="max-w-md" /><Badge variant="outline">{visible.length} shown · {products.length} available</Badge></div>
    <div className="max-h-[60vh] space-y-1 overflow-auto rounded-lg border p-2">
      {visible.map((product) => <label key={product.id} className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-2 hover:bg-muted/50"><input type="checkbox" className="mt-1" checked={Boolean(published[product.id])} onChange={(event) => setPublished((current) => ({ ...current, [product.id]: event.target.checked }))} /><span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{product.title}</span><span className="text-xs text-muted-foreground">{product.baseSku} · {product.category.name} · {product.productType}</span></span></label>)}
      {!visible.length ? <p className="p-4 text-center text-sm text-muted-foreground">No matching products.</p> : null}
    </div>
    <Button className="mt-3" onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save catalogue visibility'}</Button>
  </SectionCard>;
}
