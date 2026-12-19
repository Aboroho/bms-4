'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Copy, KeyRound, Play, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { generateIdempotencyKey } from '@/lib/utils';
import { ECOMMERCE_OPENAPI } from '@/features/ecommerce/domain/openapi';
import { getEcommercePlaygroundRoutes } from '@/features/ecommerce/domain/playground-catalog';
import {
  correctEcommerceOrderSiteAttributionAction,
  createEcommerceSiteAction,
  issueEcommerceCredentialAction,
  issueEcommerceFeedTokenAction,
  issueEcommercePublicTrackingTokenAction,
  previewEcommerceDeliveryRatesAction,
  previewEcommerceTrackingMappingAction,
  retryEcommerceTrackingAction,
  retryEcommerceTrackingEventAction,
  revokeEcommerceCredentialAction,
  testEcommerceBkashCredentialsAction,
  testEcommerceTrackingProviderAction,
  updateEcommercePaymentSettingsAction,
  updateEcommerceTrackingSettingsAction,
  updateEcommerceProductsAction,
  updateEcommerceSiteAction,
  updateEcommerceStoresAction,
} from '@/features/ecommerce/server/actions';

type SiteSummary = { id: string; name: string; slug: string; publicBaseUrl: string | null; isActive: boolean; catalogMode: string; codEnabled: boolean; storeCount: number; credentialCount: number; createdAt: string };
type StoreOption = { id: string; name: string; code: string; type: string };
type SiteStore = { storeId: string; name: string; code: string; type: string; isActive: boolean; isOrderStore: boolean };
type ProductOption = { id: string; title: string; baseSku: string; productType: string; category: { name: string }; isPublished: boolean };
type Credential = { id: string; label: string; keyPrefix: string; scopes: unknown[]; isTest: boolean; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string };
type TrackingLog = { id: string; orderId: string; eventType: string; status: string; attempts: number; nextAttemptAt: string; lastHttpStatus: number | null; lastError: string | null; deliveredAt: string | null; createdAt: string };
type EcommerceTrackingSettingsView = {
  siteId: string;
  meta: { enabled: boolean; pixelId: string | null; accessTokenConfigured: boolean };
  google: { enabled: boolean; measurementId: string | null; apiSecretConfigured: boolean };
  tiktok: { enabled: boolean; pixelId: string | null; accessTokenConfigured: boolean };
  eventToggles: Record<string, boolean>;
  dataMapping: Record<string, unknown>;
  version: number;
  publicTrackingTokenConfigured: boolean;
};
type EcommerceTrackingEventLog = { id: string; platform: string; eventName: string; eventId: string; status: string; attempts: number; nextAttemptAt: string; lastHttpStatus: number | null; lastError: string | null; deliveredAt: string | null; createdAt: string };
type EcommerceDeliveryPreview = {
  subtotal: string;
  currency: 'BDT';
  rates: Array<{
    district: string;
    deliveryCharge: string;
    rateSource: 'FREE_SHIPPING_THRESHOLD' | 'TEMPLATE_RATE' | 'DISTRICT_RATE' | 'DEFAULT_RATE';
    templateName?: string;
    templatePriority?: number;
  }>;
};
type EcommerceDeliveryTemplateInput = { name: string; priority: number; districts: string[]; deliveryCharge: string | number };
type SiteDetail = {
  id: string;
  name: string;
  slug: string;
  publicBaseUrl: string | null;
  isActive: boolean;
  configuration: null | {
    orderStoreId: string | null;
    allowLowStockOrders: boolean;
    currency: string;
    codEnabled: boolean;
    guestCheckoutEnabled: boolean;
    defaultDeliveryCharge: string;
    freeShippingThreshold: string | null;
    shippingRules: unknown;
    catalogMode: 'ALL_ACTIVE' | 'SELECTED';
    metaFeedEnabled: boolean;
    metaFeedTitle: string | null;
    metaFeedDescription: string | null;
    trackingWebhookUrl: string | null;
    trackingWebhookSecretConfigured: boolean;
    metaFeedTokenConfigured: boolean;
  };
  stores: SiteStore[];
  credentials: Credential[];
  counts: { orders: number; products: number; trackingLogs: number };
};

function actionError(result: { error: string; fieldErrors?: Record<string, string[]> }) {
  return result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error;
}

type ParsedDeliveryRules = { districtCharges: Record<string, string | number>; deliveryChargeTemplates: EcommerceDeliveryTemplateInput[] };

function parseDeliveryRulesJson(districtChargesJson: string, templatesJson: string): ParsedDeliveryRules | null {
  let districtCharges: unknown;
  try { districtCharges = JSON.parse(districtChargesJson || '{}'); } catch { toast.error('District charges must be valid JSON.'); return null; }
  if (!districtCharges || typeof districtCharges !== 'object' || Array.isArray(districtCharges)) {
    toast.error('District charges must be a JSON object.');
    return null;
  }
  let deliveryChargeTemplates: unknown;
  try { deliveryChargeTemplates = JSON.parse(templatesJson || '[]'); } catch { toast.error('Delivery-charge templates must be valid JSON.'); return null; }
  if (!Array.isArray(deliveryChargeTemplates)) {
    toast.error('Delivery-charge templates must be a JSON array.');
    return null;
  }
  return {
    districtCharges: districtCharges as Record<string, string | number>,
    deliveryChargeTemplates: deliveryChargeTemplates as EcommerceDeliveryTemplateInput[],
  };
}

function SectionCard({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return <Card><CardHeader><CardTitle className="text-base">{title}</CardTitle>{description ? <CardDescription>{description}</CardDescription> : null}</CardHeader><CardContent>{children}</CardContent></Card>;
}

export function EcommerceSiteList({ sites, canManage, query, status, page, pageCount, total }: {
  sites: SiteSummary[];
  canManage: boolean;
  query: string;
  status: 'all' | 'active' | 'inactive';
  page: number;
  pageCount: number;
  total: number;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [name, setName] = React.useState('');
  const [slug, setSlug] = React.useState('');
  const [url, setUrl] = React.useState('');
  const create = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await createEcommerceSiteAction({ name, slug, publicBaseUrl: url || null });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(`Storefront "${result.data.name}" created.`);
      router.push(`/ecommerce/${result.data.id}`);
      router.refresh();
    });
  };
  const pageHref = (targetPage: number) => {
    const params = new URLSearchParams();
    if (query) params.set('q', query);
    if (status !== 'all') params.set('status', status);
    params.set('page', String(targetPage));
    return `/ecommerce?${params.toString()}`;
  };
  const toggleSite = (site: SiteSummary) => {
    const confirmation = site.isActive
      ? `Deactivate "${site.name}"? Storefront API access will stop, but site configuration, credentials, attribution and existing orders will be retained. You can reactivate it later.`
      : `Reactivate "${site.name}"? Its site-bound API credentials will work again and the public storefront can accept requests.`;
    if (!window.confirm(confirmation)) return;
    startTransition(async () => {
      const result = await updateEcommerceSiteAction({ siteId: site.id, isActive: !site.isActive });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success(`Storefront "${site.name}" ${site.isActive ? 'deactivated' : 'reactivated'}.`);
      router.refresh();
    });
  };

  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
    <div className="space-y-3">
      <SectionCard title="Storefront sites" description="Search and filter the site directory. Deactivation is reversible and retains site history.">
        <form action="/ecommerce" method="get" className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_150px_auto]">
          <div className="space-y-1"><Label htmlFor="ecommerce-site-search">Search sites</Label><Input id="ecommerce-site-search" name="q" defaultValue={query} maxLength={100} placeholder="Name, slug or storefront URL" /></div>
          <div className="space-y-1"><Label htmlFor="ecommerce-site-status">Status</Label><select id="ecommerce-site-status" name="status" defaultValue={status} className="h-10 w-full rounded-md border bg-background px-3 text-sm"><option value="all">All sites</option><option value="active">Active</option><option value="inactive">Inactive</option></select></div>
          <div className="flex items-end"><Button type="submit" variant="outline">Search</Button></div>
        </form>
        <p className="mt-3 text-xs text-muted-foreground" aria-live="polite">{total} site(s) · page {page} of {Math.max(pageCount, 1)}</p>
      </SectionCard>
      {sites.length ? sites.map((site) => <div key={site.id} className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4 transition hover:border-primary/50 hover:shadow-sm">
        <Link href={`/ecommerce/${site.id}`} className="min-w-0 flex-1">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{site.name}</h2><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></div><p className="mt-1 text-sm text-muted-foreground">/{site.slug}{site.publicBaseUrl ? ` · ${site.publicBaseUrl}` : ''}</p></div>
            <span className="text-xs text-muted-foreground">{site.catalogMode === 'SELECTED' ? 'Selected catalogue' : 'All active products'} · COD {site.codEnabled ? 'on' : 'off'}</span>
          </div>
          <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground"><span>{site.storeCount} store(s)</span><span>{site.credentialCount} credential(s)</span><span>Created {new Date(site.createdAt).toLocaleDateString()}</span></div>
        </Link>
        {canManage ? <Button type="button" size="sm" variant={site.isActive ? 'outline' : 'secondary'} onClick={() => toggleSite(site)} disabled={pending}>{site.isActive ? 'Deactivate' : 'Reactivate'}</Button> : null}
      </div>) : <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">{query || status !== 'all' ? 'No sites match these filters.' : 'No Ecommerce sites yet. Create a site to start configuring an isolated storefront.'}</div>}
      {pageCount > 1 ? <nav aria-label="Ecommerce site pages" className="flex items-center justify-between gap-3 rounded-xl border p-3">
        {page > 1 ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page - 1)}>Previous</Link></Button> : <Button variant="outline" size="sm" disabled>Previous</Button>}
        <span className="text-sm text-muted-foreground">Page {page} of {pageCount}</span>
        {page < pageCount ? <Button asChild variant="outline" size="sm"><Link href={pageHref(page + 1)}>Next</Link></Button> : <Button variant="outline" size="sm" disabled>Next</Button>}
      </nav> : null}
    </div>
    {canManage ? <SectionCard title="Create storefront" description="Each storefront has its own API credentials, catalogue rules, fulfilment stores, and shipping configuration.">
      <form onSubmit={create} className="space-y-3">
        <div className="space-y-1"><Label htmlFor="ecommerce-site-name">Site name</Label><Input id="ecommerce-site-name" required minLength={2} maxLength={150} value={name} onChange={(event) => setName(event.target.value)} placeholder="Main online store" /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-site-slug">Site slug</Label><Input id="ecommerce-site-slug" required maxLength={100} pattern="[a-z0-9]+(-[a-z0-9]+)*" value={slug} onChange={(event) => setSlug(event.target.value)} placeholder="main-online-store" /><p className="text-xs text-muted-foreground">Lowercase letters, numbers and hyphens.</p></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-site-url">Public storefront URL (optional during setup)</Label><Input id="ecommerce-site-url" type="url" value={url} onChange={(event) => setUrl(event.target.value)} placeholder="https://shop.example.com" /></div>
        <Button type="submit" disabled={pending}><Plus className="mr-2 size-4" />Create site</Button>
      </form>
    </SectionCard> : null}
  </div>;
}

export function EcommerceSiteNav({ site, canManage, canKeys, canPlayground, canTracking, canAnalytics = false }: { site: Pick<SiteDetail, 'id' | 'name' | 'isActive'>; canManage: boolean; canKeys: boolean; canPlayground: boolean; canTracking: boolean; canAnalytics?: boolean }) {
  const base = `/ecommerce/${site.id}`;
  const links: Array<[string, string]> = [['Overview', base]];
  if (canManage) links.push(['Configuration', `${base}/config`], ['Delivery', `${base}/delivery`], ['Payments', `${base}/payments`], ['Stores', `${base}/stores`], ['Catalogue', `${base}/catalog`]);
  if (canKeys) links.push(['API keys', `${base}/keys`]);
  if (canPlayground) links.push(['Playground', `${base}/playground`]);
  if (canTracking) links.push(['Tracking', `${base}/tracking`]);
  if (canAnalytics) links.push(['Analytics', `${base}/analytics`]);
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2"><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge><span className="text-sm text-muted-foreground">{site.name}</span></div>
    <nav aria-label="Ecommerce site sections" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1"><div className="flex gap-1 rounded-xl border bg-muted/60 p-1">
      {links.map(([label, href]) => <Link key={href} href={href} className="shrink-0 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-card hover:text-foreground">{label}</Link>)}
    </div></nav>
  </div>;
}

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

export function EcommerceCredentialsPanel({ siteId, credentials, canManage }: { siteId: string; credentials: Credential[]; canManage: boolean }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [label, setLabel] = React.useState('Production storefront');
  const [scopes, setScopes] = React.useState({ read: true, write: true, customer: true });
  const [expiry, setExpiry] = React.useState('');
  const [issuedSecret, setIssuedSecret] = React.useState<string | null>(null);
  const create = () => startTransition(async () => {
    const result = await issueEcommerceCredentialAction({ siteId, label, scopes: Object.entries(scopes).filter(([, enabled]) => enabled).map(([scope]) => scope), expiresAt: expiry ? new Date(expiry).toISOString() : null });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setIssuedSecret(result.data.secret);
    toast.success('API credential created. Copy it now; it cannot be retrieved later.');
    router.refresh();
  });
  const revoke = (credential: Credential) => {
    if (!window.confirm(`Revoke ${credential.label} (${credential.keyPrefix})? Existing requests will stop authenticating.`)) return;
    startTransition(async () => {
      const result = await revokeEcommerceCredentialAction({ siteId, credentialId: credential.id });
      if (!result.ok) { toast.error(actionError(result)); return; }
      toast.success('Credential revoked.');
      router.refresh();
    });
  };
  return <div className="space-y-4">
    {canManage ? <SectionCard title="Create API credential" description="Credentials are high-entropy, SHA-256 hashed at rest, bound to this site, and displayed only once.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="credential-label">Label</Label><Input id="credential-label" value={label} onChange={(event) => setLabel(event.target.value)} maxLength={80} /></div>
        <div className="space-y-1"><Label htmlFor="credential-expiry">Expires (optional)</Label><Input id="credential-expiry" type="datetime-local" value={expiry} onChange={(event) => setExpiry(event.target.value)} /></div>
        <div className="flex flex-wrap gap-4 sm:col-span-2">{(['read', 'write', 'customer'] as const).map((scope) => <label key={scope} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={scopes[scope]} onChange={(event) => setScopes((current) => ({ ...current, [scope]: event.target.checked }))} />{scope}</label>)}</div>
        <div className="sm:col-span-2"><Button onClick={create} disabled={pending || !Object.values(scopes).some(Boolean)}><KeyRound className="mr-2 size-4" />{pending ? 'Creating…' : 'Create live credential'}</Button></div>
      </div>
      {issuedSecret ? <div className="mt-4 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3" role="alert">
        <p className="flex items-center gap-2 text-sm font-semibold"><ShieldAlert className="size-4" />Copy now — this key will not be shown again.</p>
        <div className="mt-2 flex flex-wrap gap-2"><code className="min-w-0 flex-1 break-all rounded bg-background p-2 text-xs">{issuedSecret}</code><Button variant="outline" size="sm" onClick={() => { void navigator.clipboard.writeText(issuedSecret); toast.success('Copied to clipboard.'); }}><Copy className="mr-1 size-3" />Copy</Button><Button variant="ghost" size="sm" onClick={() => setIssuedSecret(null)}>Hide</Button></div>
      </div> : null}
    </SectionCard> : null}
    <SectionCard title="Credentials for this site" description="Only key prefixes and status metadata are retained in admin views; API secrets and hashes are never displayed.">
      <div className="space-y-2">
        {credentials.length ? credentials.map((credential) => <div key={credential.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3">
          <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{credential.label}</span><Badge variant={credential.isTest ? 'secondary' : 'outline'}>{credential.isTest ? 'Test' : 'Live'}</Badge><code className="text-xs">{credential.keyPrefix}…</code>{credential.revokedAt ? <Badge variant="destructive">Revoked</Badge> : null}</div><p className="mt-1 text-xs text-muted-foreground">Scopes: {credential.scopes.join(', ')} · {credential.lastUsedAt ? `Last used ${new Date(credential.lastUsedAt).toLocaleString()}` : 'Never used'}{credential.expiresAt ? ` · Expires ${new Date(credential.expiresAt).toLocaleDateString()}` : ''}</p></div>
          {canManage && !credential.revokedAt ? <Button size="sm" variant="destructive" onClick={() => revoke(credential)} disabled={pending}>Revoke</Button> : null}
        </div>) : <p className="text-sm text-muted-foreground">No credentials have been issued.</p>}
      </div>
    </SectionCard>
  </div>;
}

const PLAYGROUND_ROUTES = getEcommercePlaygroundRoutes();

export function EcommercePlayground({ siteId }: { siteId: string }) {
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState<string>(PLAYGROUND_ROUTES[0]?.id ?? '');
  const [search, setSearch] = React.useState('');
  const [method, setMethod] = React.useState<string>(PLAYGROUND_ROUTES[0]?.method ?? 'GET');
  const [path, setPath] = React.useState<string>(PLAYGROUND_ROUTES[0]?.path ?? '');
  const [body, setBody] = React.useState<string>(PLAYGROUND_ROUTES[0]?.body ?? '');
  const [publicTrackingKey, setPublicTrackingKey] = React.useState('');
  const [feedToken, setFeedToken] = React.useState('');
  const [storefrontOrigin, setStorefrontOrigin] = React.useState('');
  const [requestHeaders, setRequestHeaders] = React.useState('{}');
  const [curlCommand, setCurlCommand] = React.useState('');
  const [result, setResult] = React.useState<string>('');
  const [idempotencyKey, setIdempotencyKey] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');
  const [showApiKey, setShowApiKey] = React.useState(false);
  const [customerToken, setCustomerToken] = React.useState('');
  const [showCustomerToken, setShowCustomerToken] = React.useState(false);
  const [customerSessionActive, setCustomerSessionActive] = React.useState(false);
  const choose = (routeId: string) => {
    const route = PLAYGROUND_ROUTES.find((candidate) => candidate.id === routeId);
    if (!route) return;
    setSelected(route.id);
    setMethod(route.method);
    setPath(route.path);
    setBody(route.body);
    setResult('');
  };
  const selectedRoute = PLAYGROUND_ROUTES.find((route) => route.id === selected);
  const filteredRoutes = PLAYGROUND_ROUTES.filter((route) => `${route.tag} ${route.method} ${route.path} ${route.summary}`.toLowerCase().includes(search.toLowerCase()));
  const groupedRoutes = filteredRoutes.reduce<Record<string, typeof PLAYGROUND_ROUTES>>((groups, route) => {
    (groups[route.tag] ??= []).push(route);
    return groups;
  }, {});
  const run = () => {
    const routePath = path.split('?')[0];
    const isOrderCreate = ['orders', 'checkout'].includes(routePath) && method === 'POST';
    const isBkashCreate = routePath === 'payments/bkash' && method === 'POST';
    const hasIdempotency = selectedRoute?.parameters.some((parameter) => parameter.in === 'header' && parameter.name.toLowerCase() === 'idempotency-key') ?? false;
    const usesTemporaryTestKey = !apiKey.trim();
    const usesTestApiKey = usesTemporaryTestKey || apiKey.trim().startsWith('ec_test_');
    if (isBkashCreate && usesTestApiKey) {
      toast.error('bKash checkout cannot use a temporary or site TEST API key. Paste a site LIVE API key and use bKash sandbox credentials with a test wallet unless a live charge is intended.');
      return;
    }
    const confirmationRequired = method !== 'GET' || Boolean(selectedRoute?.requiresConfirmation);
    if (confirmationRequired) {
      const message = isBkashCreate
        ? 'This uses the pasted site API key and starts a real bKash provider checkout in its configured environment. It can create an order and charge a customer. Use only sandbox credentials/test wallet unless a live charge is intended. Continue?'
        : selectedRoute?.requiresConfirmation
          ? 'This provider callback can execute or query bKash and settle or update a real payment. Continue only when deliberately replaying a valid callback against the configured environment.'
          : isOrderCreate
            ? usesTemporaryTestKey
              ? 'This creates a TEST order using a short-lived site test credential. The order is marked as test data but uses the real configured order store and reservation policy. Continue?'
              : 'This request uses the pasted API key. If it is a live key, this can create a live order and affect real inventory. Continue?'
            : `Send this ${method} write to the real site-bound API? Customer or catalogue writes are not sandboxed.${usesTemporaryTestKey ? ' A short-lived test API key will be used.' : ''}`;
      if (!window.confirm(message)) return;
    }
    let parsedBody: unknown;
    if (body.trim()) {
      try { parsedBody = JSON.parse(body); } catch { return toast.error('Request body must be valid JSON.'); }
    }
    const key = hasIdempotency ? (idempotencyKey || `playground-${generateIdempotencyKey()}`) : undefined;
    let customHeaders: Record<string, string>;
    try { customHeaders = JSON.parse(requestHeaders) as Record<string, string>; } catch { return toast.error('Additional headers must be a valid JSON object.'); }
    if (!customHeaders || Array.isArray(customHeaders) || typeof customHeaders !== 'object' || Object.entries(customHeaders).some(([name, value]) => !['if-match', 'if-none-match', 'accept-language', 'x-requested-with'].includes(name.toLowerCase()) || typeof value !== 'string')) return toast.error('Only If-Match, If-None-Match, Accept-Language and X-Requested-With additional headers are allowed.');
    const redactBody = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(redactBody);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [
        name,
        /token|password|secret|authorization|api.?key|phone|email|address|customer|visitor|session|page.?url|referrer/i.test(name) ? '<REDACTED>' : redactBody(item),
      ]));
    };
    const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const curlHeaders = ['Authorization: Bearer <API_KEY>'];
    if (customerToken.trim()) curlHeaders.push('X-Ecommerce-Customer-Token: <CUSTOMER_TOKEN>');
    if (publicTrackingKey.trim()) curlHeaders.push('X-Ecommerce-Public-Tracking-Key: <PUBLIC_TRACKING_KEY>');
    if (feedToken.trim()) curlHeaders.push('X-Ecommerce-Feed-Token: <FEED_TOKEN>');
    if (storefrontOrigin.trim()) curlHeaders.push(`Origin: ${storefrontOrigin.trim()}`);
    if (key) curlHeaders.push('Idempotency-Key: <IDEMPOTENCY_KEY>');
    for (const [name, value] of Object.entries(customHeaders)) curlHeaders.push(`${name}: ${value}`);
    if (body.trim()) curlHeaders.push('Content-Type: application/json');
    const curlUrl = new URL(`/api/ecommerce/v1/${path}`, window.location.origin);
    for (const name of new Set(curlUrl.searchParams.keys())) {
      if (/phone|token|signature|^state$|order.?code/i.test(name)) curlUrl.searchParams.set(name, '<REDACTED>');
    }
    const curlLines = [`curl -i -X ${method} ${shellQuote(curlUrl.toString())}`, ...curlHeaders.map((header) => `  -H ${shellQuote(header)}`)];
    if (parsedBody !== undefined) curlLines.push(`  --data ${shellQuote(JSON.stringify(redactBody(parsedBody)))}`);
    setCurlCommand(curlLines.join(' \\\n'));
    if (key) setIdempotencyKey(key);
    startTransition(async () => {
      const response = await fetch('/api/ecommerce/v1/admin/playground', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          siteId, path, method, body: parsedBody, idempotencyKey: key,
          apiKey: apiKey.trim() || undefined,
          customerToken: customerToken.trim() || undefined,
          publicTrackingKey: publicTrackingKey.trim() || undefined,
          feedToken: feedToken.trim() || undefined,
          storefrontOrigin: storefrontOrigin.trim() || undefined,
          headers: customHeaders,
          confirmedWrite: confirmationRequired,
        }),
      });
      const payload = await response.json() as { ok?: boolean; data?: { status?: number; headers?: Record<string, string | null>; body?: unknown; customerToken?: string | null; customerSessionActive?: boolean; usedTemporaryTestCredential?: boolean }; error?: { message?: string } };
      if (!response.ok || !payload.ok) {
        setResult(JSON.stringify(payload, null, 2));
        toast.error(payload.error?.message ?? 'Playground request failed.');
        return;
      }
      if (payload.data?.customerToken) {
        setCustomerToken(payload.data.customerToken);
        setCustomerSessionActive(true);
      } else if (routePath === 'customers/logout') {
        setCustomerToken('');
        setCustomerSessionActive(false);
      } else {
        setCustomerSessionActive(Boolean(payload.data?.customerSessionActive));
      }
      setResult(JSON.stringify({
        status: payload.data?.status,
        headers: payload.data?.headers,
        usedTemporaryTestCredential: payload.data?.usedTemporaryTestCredential,
        customerSessionActive: payload.data?.customerSessionActive,
        body: payload.data?.body,
      }, null, 2));
      toast.success(`API returned HTTP ${payload.data?.status ?? response.status}.`);
    });
  };

  return <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
    <SectionCard title="Versioned API test console" description="API and customer credentials exist only in this page's memory. A blank API-key field uses a temporary test key through the admin proxy; a pasted key tests its real scopes and site binding.">
      <div className="space-y-3">
        <div className="space-y-1"><Label htmlFor="playground-api-key">API key (optional)</Label><div className="flex gap-2"><Input id="playground-api-key" type={showApiKey ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Blank = short-lived site test key" className="font-mono text-xs" /><Button type="button" variant="outline" onClick={() => setShowApiKey((value) => !value)}>{showApiKey ? 'Mask' : 'Show'}</Button></div><p className="text-xs text-muted-foreground">Never saved, logged, copied into cURL, or returned by the proxy.</p></div>
        <div className="space-y-1"><Label htmlFor="playground-customer-token">Customer token (optional)</Label><div className="flex gap-2"><Input id="playground-customer-token" type={showCustomerToken ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={customerToken} onChange={(event) => { setCustomerToken(event.target.value); setCustomerSessionActive(Boolean(event.target.value)); }} placeholder="Register/login can populate this field" className="font-mono text-xs" /><Button type="button" variant="outline" onClick={() => setShowCustomerToken((value) => !value)}>{showCustomerToken ? 'Mask' : 'Show'}</Button></div><p className="text-xs text-muted-foreground">{customerSessionActive ? 'Customer session active in page memory.' : 'No customer session supplied.'}</p></div>
        <div className="space-y-1"><Label htmlFor="playground-search">Search documented operations</Label><Input id="playground-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search route, method, tag, or description" /></div>
        <div className="space-y-1"><Label htmlFor="playground-example">OpenAPI operation catalog ({PLAYGROUND_ROUTES.length} operations)</Label><select id="playground-example" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={selected} onChange={(event) => choose(event.target.value)}>{Object.entries(groupedRoutes).map(([tag, routes]) => <optgroup key={tag} label={tag}>{routes.map((route) => <option key={route.id} value={route.id}>{route.method} /{route.path} — {route.summary}</option>)}</optgroup>)}</select>{filteredRoutes.length === 0 ? <p className="text-xs text-muted-foreground">No operations match this search.</p> : null}</div>
        <div className="grid gap-3 sm:grid-cols-[120px_1fr]"><div className="space-y-1"><Label htmlFor="playground-method">Method</Label><select id="playground-method" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={method} onChange={(event) => setMethod(event.target.value)}>{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => <option key={value}>{value}</option>)}</select></div><div className="space-y-1"><Label htmlFor="playground-path">API path (relative to v1)</Label><Input id="playground-path" value={path} onChange={(event) => setPath(event.target.value)} spellCheck={false} className="font-mono text-xs" /></div></div>
        <div className="space-y-1"><Label htmlFor="playground-body">JSON body</Label><Textarea id="playground-body" value={body} onChange={(event) => setBody(event.target.value)} rows={10} spellCheck={false} className="font-mono text-xs" placeholder="{}" /></div>
        {selectedRoute?.parameters.some((parameter) => parameter.in === 'header' && parameter.name.toLowerCase() === 'idempotency-key') ? <div className="space-y-1"><Label htmlFor="playground-idempotency">Idempotency-Key</Label><Input id="playground-idempotency" value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} placeholder="Generated for each new request" /></div> : null}
        <div className="grid gap-3 sm:grid-cols-2"><div className="space-y-1"><Label htmlFor="playground-public-tracking-key">Public tracking key (optional)</Label><Input id="playground-public-tracking-key" type="password" autoComplete="off" value={publicTrackingKey} onChange={(event) => setPublicTrackingKey(event.target.value)} /></div><div className="space-y-1"><Label htmlFor="playground-feed-token">Feed token (optional)</Label><Input id="playground-feed-token" type="password" autoComplete="off" value={feedToken} onChange={(event) => setFeedToken(event.target.value)} /></div></div>
        <div className="space-y-1"><Label htmlFor="playground-storefront-origin">Storefront Origin (for public browser routes)</Label><Input id="playground-storefront-origin" type="url" value={storefrontOrigin} onChange={(event) => setStorefrontOrigin(event.target.value)} placeholder="https://shop.example.com" /></div>
        <div className="space-y-1"><Label htmlFor="playground-extra-headers">Additional request headers (JSON)</Label><Textarea id="playground-extra-headers" value={requestHeaders} onChange={(event) => setRequestHeaders(event.target.value)} rows={2} spellCheck={false} className="font-mono text-xs" /><p className="text-xs text-muted-foreground">Allowed: If-Match, If-None-Match, Accept-Language and X-Requested-With. Auth and capability headers have dedicated masked fields.</p></div>
        <div className="flex flex-wrap gap-2"><Button onClick={run} disabled={pending}><Play className="mr-2 size-4" />{pending ? 'Calling API…' : 'Send request'}</Button><Button type="button" variant="outline" onClick={() => { setResult(''); setCurlCommand(''); setIdempotencyKey(''); setApiKey(''); setCustomerToken(''); setPublicTrackingKey(''); setFeedToken(''); setCustomerSessionActive(false); }}><RefreshCw className="mr-2 size-4" />Clear result and credentials</Button></div>
        {curlCommand ? <div className="space-y-1"><Label>Safe cURL template</Label><div className="flex gap-2"><Textarea readOnly value={curlCommand} rows={4} className="font-mono text-xs" /><Button type="button" variant="outline" onClick={() => { void navigator.clipboard.writeText(curlCommand); toast.success('Copied safe cURL template. Replace placeholders locally; no session credentials were copied.'); }}><Copy className="mr-1 size-4" />Copy</Button></div></div> : null}
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs leading-relaxed text-muted-foreground"><strong className="text-foreground">Safety:</strong> every write requires confirmation. Blank-key COD orders use a short-lived test credential and are marked test; they still follow real order/store/inventory policy. bKash requires a pasted site LIVE API key and makes a real request to the configured bKash environment; use sandbox merchant credentials and a test wallet unless a live charge is intended. Request history is not retained. The cURL template uses placeholders and redacts passwords/tokens.</div>
      </div>
    </SectionCard>
    <SectionCard title="Response" description="Secrets are removed from response JSON. Customer tokens from login/register are placed only into the page-memory token field.">
      <pre className="max-h-[70vh] min-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs" aria-live="polite">{result || 'Run a request to see the response.'}</pre>
    </SectionCard>
  </div>;
}

export function EcommerceTrackingLogs({ siteId, logs, canRetry }: { siteId: string; logs: TrackingLog[]; canRetry: boolean }) {
  const router = useRouter();
  const [pendingId, setPendingId] = React.useState<string | null>(null);
  const retry = async (logId: string) => {
    if (!window.confirm('Queue this delivery for an immediate retry?')) return;
    setPendingId(logId);
    const result = await retryEcommerceTrackingAction({ siteId, logId });
    setPendingId(null);
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success('Tracking delivery queued. The cron endpoint will retry it.');
    router.refresh();
  };
  return <SectionCard title="Tracking delivery outbox" description="Only sanitized order identifiers/statuses are sent. Automatic retries are cron-triggered; this dashboard can queue a manual retry.">
    {logs.length ? <div className="space-y-2">{logs.map((log) => <div key={log.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3">
      <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge variant={log.status === 'DELIVERED' ? 'default' : log.status === 'FAILED' ? 'destructive' : 'secondary'}>{log.status}</Badge><span className="text-sm font-medium">{log.eventType}</span><code className="text-xs">{log.orderId}</code></div><p className="mt-1 text-xs text-muted-foreground">{new Date(log.createdAt).toLocaleString()} · attempt {log.attempts}{log.lastHttpStatus ? ` · HTTP ${log.lastHttpStatus}` : ''}{log.deliveredAt ? ` · delivered ${new Date(log.deliveredAt).toLocaleString()}` : ''}</p>{log.lastError ? <p className="mt-1 text-xs text-destructive">{log.lastError}</p> : null}</div>
      {canRetry && ['FAILED', 'RETRY'].includes(log.status) ? <Button size="sm" variant="outline" onClick={() => void retry(log.id)} disabled={pendingId === log.id}>{pendingId === log.id ? 'Queueing…' : 'Retry'}</Button> : null}
    </div>)}</div> : <p className="text-sm text-muted-foreground">No webhook delivery events have been queued. Configure a tracking webhook to start an outbox.</p>}
  </SectionCard>;
}

const TRACKING_EVENTS = ['PageView', 'ViewContent', 'Search', 'AddToCart', 'RemoveFromCart', 'ViewCart', 'InitiateCheckout', 'AddPaymentInfo', 'AddShippingInfo', 'Purchase', 'Login', 'Lead', 'CompleteRegistration'] as const;
const TRACKING_PLATFORMS = ['meta', 'google', 'tiktok'] as const;

export function EcommerceTrackingAdmin({ siteId, settings, events, canManage, canRetry }: {
  siteId: string;
  settings: EcommerceTrackingSettingsView;
  events: EcommerceTrackingEventLog[];
  canManage: boolean;
  canRetry: boolean;
}) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [metaEnabled, setMetaEnabled] = React.useState(settings.meta.enabled);
  const [metaPixelId, setMetaPixelId] = React.useState('');
  const [metaToken, setMetaToken] = React.useState('');
  const [clearMetaToken, setClearMetaToken] = React.useState(false);
  const [googleEnabled, setGoogleEnabled] = React.useState(settings.google.enabled);
  const [googleMeasurementId, setGoogleMeasurementId] = React.useState('');
  const [googleApiSecret, setGoogleApiSecret] = React.useState('');
  const [clearGoogleSecret, setClearGoogleSecret] = React.useState(false);
  const [tiktokEnabled, setTiktokEnabled] = React.useState(settings.tiktok.enabled);
  const [tiktokPixelId, setTiktokPixelId] = React.useState('');
  const [tiktokToken, setTiktokToken] = React.useState('');
  const [clearTiktokToken, setClearTiktokToken] = React.useState(false);
  const [eventToggles, setEventToggles] = React.useState<Record<string, boolean>>(settings.eventToggles);
  const [mappingJson, setMappingJson] = React.useState(JSON.stringify(settings.dataMapping, null, 2));
  const [resetMapping, setResetMapping] = React.useState(false);
  const [previewPlatform, setPreviewPlatform] = React.useState<(typeof TRACKING_PLATFORMS)[number]>('meta');
  const [previewEvent, setPreviewEvent] = React.useState<(typeof TRACKING_EVENTS)[number]>('Purchase');
  const [preview, setPreview] = React.useState('');
  const [testCode, setTestCode] = React.useState('');
  const [pendingEvent, setPendingEvent] = React.useState<string | null>(null);
  const [issuedPublicTrackingToken, setIssuedPublicTrackingToken] = React.useState<string | null>(null);

  const rotatePublicTrackingToken = () => startTransition(async () => {
    const result = await issueEcommercePublicTrackingTokenAction({ siteId });
    if (!result.ok) { toast.error(actionError(result)); return; }
    setIssuedPublicTrackingToken(result.data.token);
    toast.success('Public browser tracking key rotated. Copy it now; plaintext is not stored.');
    router.refresh();
  });

  const save = () => {
    let mapping: unknown;
    try { mapping = JSON.parse(mappingJson || '{}'); } catch { return toast.error('Tracking mapping must be valid JSON.'); }
    startTransition(async () => {
      const result = await updateEcommerceTrackingSettingsAction({
        siteId,
        meta: { enabled: metaEnabled, ...(metaPixelId.trim() ? { pixelId: metaPixelId.trim() } : {}), ...(metaToken ? { accessToken: metaToken } : {}), clearAccessToken: clearMetaToken },
        google: { enabled: googleEnabled, ...(googleMeasurementId.trim() ? { measurementId: googleMeasurementId.trim() } : {}), ...(googleApiSecret ? { apiSecret: googleApiSecret } : {}), clearApiSecret: clearGoogleSecret },
        tiktok: { enabled: tiktokEnabled, ...(tiktokPixelId.trim() ? { pixelId: tiktokPixelId.trim() } : {}), ...(tiktokToken ? { accessToken: tiktokToken } : {}), clearAccessToken: clearTiktokToken },
        eventToggles: eventToggles as Record<typeof TRACKING_EVENTS[number], boolean>,
        ...(resetMapping ? { resetMapping: true } : { dataMapping: mapping as Record<string, unknown> }),
      });
      if (!result.ok) { toast.error(actionError(result)); return; }
      setMetaToken(''); setGoogleApiSecret(''); setTiktokToken('');
      setClearMetaToken(false); setClearGoogleSecret(false); setClearTiktokToken(false); setResetMapping(false);
      toast.success('Tracking configuration saved and audited.');
      router.refresh();
    });
  };

  const runPreview = () => {
    let mapping: unknown;
    if (!resetMapping) {
      try { mapping = JSON.parse(mappingJson || '{}'); } catch { return toast.error('Tracking mapping must be valid JSON.'); }
    }
    startTransition(async () => {
      const result = await previewEcommerceTrackingMappingAction({ siteId, platform: previewPlatform, eventName: previewEvent, ...(mapping ? { mapping: mapping as Record<string, unknown> } : {}) });
      if (!result.ok) { toast.error(actionError(result)); return; }
      setPreview(JSON.stringify(result.data, null, 2));
    });
  };

  const sendTest = () => startTransition(async () => {
    const result = await testEcommerceTrackingProviderAction({ siteId, platform: previewPlatform, eventName: previewEvent, testCode });
    if (!result.ok) { toast.error(actionError(result)); return; }
    if (!result.data.success) toast.error(result.data.error ?? 'Provider test failed.');
    else toast.success(`Test event delivered (HTTP ${result.data.httpStatus ?? '—'}).`);
  });

  const retryEvent = async (eventRecordId: string) => {
    if (!window.confirm('Queue this provider event for retry?')) return;
    setPendingEvent(eventRecordId);
    const result = await retryEcommerceTrackingEventAction({ siteId, eventRecordId });
    setPendingEvent(null);
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success('Provider event queued for retry.');
    router.refresh();
  };

  return <div className="space-y-4">
    <SectionCard title="Browser tracking key and privacy" description="The publishable key is site-bound and only accepts browser tracking/heartbeat requests from the configured storefront origin. It is not a provider secret.">
      <div className="space-y-3 text-sm text-muted-foreground">
        <p>Configured: <strong className="text-foreground">{settings.publicTrackingTokenConfigured ? 'Yes' : 'No'}</strong>. Rotating immediately invalidates the previous key.</p>
        <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={!canManage || pending} onClick={rotatePublicTrackingToken}>{pending ? 'Rotating…' : 'Rotate browser tracking key'}</Button></div>
        {issuedPublicTrackingToken ? <div className="rounded-lg border border-amber-500/50 bg-amber-500/5 p-3" role="alert"><p className="font-semibold text-foreground">Copy once — the plaintext key will not be shown again.</p><div className="mt-2 flex flex-wrap gap-2"><code className="min-w-0 flex-1 break-all rounded bg-background p-2 text-xs">{issuedPublicTrackingToken}</code><Button type="button" size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(issuedPublicTrackingToken); toast.success('Copied to clipboard.'); }}><Copy className="mr-1 size-3" />Copy</Button><Button type="button" size="sm" variant="ghost" onClick={() => setIssuedPublicTrackingToken(null)}>Hide</Button></div></div> : null}
        <p className="text-xs">Use this key only in the storefront client. Visitor and session identifiers are random, browser-session scoped, hashed before persistence, and expire after five inactive minutes. IP address, full URL, and user-agent data are not retained by live-visitor analytics.</p>
      </div>
    </SectionCard>
    <SectionCard title="Meta, Google and TikTok tracking" description="Credentials are encrypted at rest, masked in this page and replace-only. Required provider event fields are locked; updates are audited.">
      <div className="space-y-5">
        <div className="grid gap-4 lg:grid-cols-3">
          <div className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">Meta Conversions API</h3>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={metaEnabled} onChange={(event) => setMetaEnabled(event.target.checked)} />Enabled</label>
            <Input aria-label="Meta pixel ID" value={metaPixelId} onChange={(event) => setMetaPixelId(event.target.value)} placeholder={settings.meta.pixelId ? `Saved: ${settings.meta.pixelId} (enter to replace)` : 'Pixel ID'} maxLength={100} />
            <Input aria-label="Meta access token" type="password" autoComplete="new-password" value={metaToken} onChange={(event) => setMetaToken(event.target.value)} placeholder={settings.meta.accessTokenConfigured ? 'Saved token · enter replacement only' : 'Access token'} maxLength={2000} />
            {settings.meta.accessTokenConfigured ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={clearMetaToken} onChange={(event) => setClearMetaToken(event.target.checked)} />Clear saved access token</label> : null}
          </div>
          <div className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">Google Analytics Measurement Protocol</h3>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={googleEnabled} onChange={(event) => setGoogleEnabled(event.target.checked)} />Enabled</label>
            <Input aria-label="Google measurement ID" value={googleMeasurementId} onChange={(event) => setGoogleMeasurementId(event.target.value)} placeholder={settings.google.measurementId ? `Saved: ${settings.google.measurementId} (enter to replace)` : 'G-XXXXXXXXXX'} maxLength={100} />
            <Input aria-label="Google API secret" type="password" autoComplete="new-password" value={googleApiSecret} onChange={(event) => setGoogleApiSecret(event.target.value)} placeholder={settings.google.apiSecretConfigured ? 'Saved secret · enter replacement only' : 'API secret'} maxLength={2000} />
            {settings.google.apiSecretConfigured ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={clearGoogleSecret} onChange={(event) => setClearGoogleSecret(event.target.checked)} />Clear saved API secret</label> : null}
          </div>
          <div className="space-y-2 rounded-lg border p-3">
            <h3 className="text-sm font-semibold">TikTok Events API</h3>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={tiktokEnabled} onChange={(event) => setTiktokEnabled(event.target.checked)} />Enabled</label>
            <Input aria-label="TikTok pixel ID" value={tiktokPixelId} onChange={(event) => setTiktokPixelId(event.target.value)} placeholder={settings.tiktok.pixelId ? `Saved: ${settings.tiktok.pixelId} (enter to replace)` : 'Pixel ID'} maxLength={100} />
            <Input aria-label="TikTok access token" type="password" autoComplete="new-password" value={tiktokToken} onChange={(event) => setTiktokToken(event.target.value)} placeholder={settings.tiktok.accessTokenConfigured ? 'Saved token · enter replacement only' : 'Access token'} maxLength={2000} />
            {settings.tiktok.accessTokenConfigured ? <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={clearTiktokToken} onChange={(event) => setClearTiktokToken(event.target.checked)} />Clear saved access token</label> : null}
          </div>
        </div>
        <div>
          <h3 className="mb-2 text-sm font-semibold">Event toggles</h3>
          <div className="flex flex-wrap gap-2">{TRACKING_EVENTS.map((name) => <label key={name} className="flex items-center gap-2 rounded-md border px-3 py-2 text-xs"><input type="checkbox" checked={eventToggles[name] ?? true} onChange={(event) => setEventToggles((current) => ({ ...current, [name]: event.target.checked }))} />{name}</label>)}</div>
        </div>
        <div className="space-y-2">
          <div><h3 className="text-sm font-semibold">Editable event data mapping</h3><p className="text-xs text-muted-foreground">JSON shape: platform → event → output field → {`{source, transform, defaultValue}`}. Sources are whitelisted; transforms: identity, trim, lowercase, uppercase, sha256, number, money, json. Required fields (event ID/name/time and provider transaction IDs) are locked. Meta and TikTok email/phone are normalized and SHA-256 hashed.</p></div>
          <Textarea aria-label="Tracking data mapping JSON" value={mappingJson} onChange={(event) => { setMappingJson(event.target.value); setResetMapping(false); }} rows={12} spellCheck={false} className="font-mono text-xs" />
          <div className="flex flex-wrap items-center gap-2"><Button type="button" variant="outline" disabled={!canManage || pending} onClick={() => { setResetMapping(true); setPreview(''); toast.message('Default mappings will be restored when you save.'); }}>Reset mapping to defaults</Button><span className="text-xs text-muted-foreground">Config version {settings.version}</span></div>
        </div>
        <div className="flex flex-wrap gap-2"><Button type="button" onClick={save} disabled={!canManage || pending}>{pending ? 'Saving…' : 'Save tracking settings'}</Button></div>
      </div>
    </SectionCard>

    <SectionCard title="Mapping preview and provider test" description="Preview uses synthetic values and hashes personal data. Test sends require a provider-issued test code; they are never sent as live conversions.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label>Platform</Label><select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={previewPlatform} onChange={(event) => setPreviewPlatform(event.target.value as typeof previewPlatform)}>{TRACKING_PLATFORMS.map((platform) => <option key={platform} value={platform}>{platform}</option>)}</select></div>
        <div className="space-y-1"><Label>Event</Label><select className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={previewEvent} onChange={(event) => setPreviewEvent(event.target.value as typeof previewEvent)}>{TRACKING_EVENTS.map((eventName) => <option key={eventName}>{eventName}</option>)}</select></div>
        <div className="space-y-1 sm:col-span-2"><Label>Provider test code</Label><Input value={testCode} onChange={(event) => setTestCode(event.target.value)} placeholder="Paste the provider test-events code" maxLength={100} /></div>
      </div>
      <div className="mt-3 flex flex-wrap gap-2"><Button type="button" variant="outline" disabled={!canManage || pending} onClick={runPreview}>Preview mapped event</Button><Button type="button" disabled={!canManage || pending || testCode.trim().length < 3} onClick={sendTest}>Send test event</Button></div>
      <pre className="mt-3 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs">{preview || 'Choose a platform and event, then preview the mapping.'}</pre>
    </SectionCard>

    <SectionCard title="Provider event delivery logs" description="These site-scoped events are deduplicated by platform, event name and event_id. Failures retry with bounded backoff; retrying never changes an order.">
      {events.length ? <div className="space-y-2">{events.map((event) => <div key={event.id} className="flex flex-wrap items-start justify-between gap-3 rounded-lg border p-3">
        <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><Badge variant={event.status === 'DELIVERED' ? 'default' : event.status === 'FAILED' ? 'destructive' : 'secondary'}>{event.status}</Badge><Badge variant="outline">{event.platform}</Badge><span className="text-sm font-medium">{event.eventName}</span><code className="text-xs">{event.eventId}</code></div><p className="mt-1 text-xs text-muted-foreground">{new Date(event.createdAt).toLocaleString()} · attempt {event.attempts}{event.lastHttpStatus ? ` · HTTP ${event.lastHttpStatus}` : ''}{event.deliveredAt ? ` · delivered ${new Date(event.deliveredAt).toLocaleString()}` : ''}</p>{event.lastError ? <p className="mt-1 text-xs text-destructive">{event.lastError}</p> : null}</div>
        {canRetry && ['FAILED', 'RETRY'].includes(event.status) ? <Button size="sm" variant="outline" onClick={() => void retryEvent(event.id)} disabled={pendingEvent === event.id}>{pendingEvent === event.id ? 'Queueing…' : 'Retry'}</Button> : null}
      </div>)}</div> : <p className="text-sm text-muted-foreground">No platform events recorded.</p>}
    </SectionCard>
  </div>;
}

export function EcommerceApiDocs() {
  type OperationSummary = { summary?: string; tags?: string[]; security?: unknown; parameters?: unknown[]; requestBody?: unknown; responses?: unknown };
  const pathDefinitions = ECOMMERCE_OPENAPI.paths as unknown as Record<string, Record<string, OperationSummary>>;
  const routes: Array<{ group: string; method: string; path: string; description: string; operation: OperationSummary }> = Object.entries(pathDefinitions)
    .flatMap(([path, operations]) => Object.entries(operations).map(([method, operation]) => ({
      group: operation.tags?.[0] ?? 'Reference',
      method: method.toUpperCase(),
      path,
      description: operation.summary ?? 'See the OpenAPI schema for request and response details.',
      operation,
    })));

  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
    <div className="space-y-4">
      <SectionCard title="Authentication and site isolation" description="Storefront routes use site-bound API credentials, except the Meta feed and public OpenAPI document.">
        <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
          <p>Send the site API key as an HTTPS Bearer token. Site IDs, prices and fulfillment-store IDs are never accepted to choose an API tenant or order store. Use the <code>read</code>, <code>write</code> and <code>customer</code> scopes according to the routes below.</p>
          <pre className="overflow-auto rounded-lg bg-muted p-3 text-xs text-foreground">{`curl -H 'Authorization: Bearer <SITE_API_KEY>' 'https://bms.example.com/api/ecommerce/v1/catalog/products?page=1&pageSize=20'`}</pre>
          <p>Customer-account routes use <code>X-Ecommerce-Customer-Token</code> from registration/login. Cart routes use <code>X-Ecommerce-Cart-Token</code>; both tokens are site-scoped and should be held securely by the storefront.</p>
          <p>The Meta feed uses a separate <code>ec_feed_…</code> token. Generate/rotate it under the site’s Configuration → Meta product feed. The full feed URL is shown once; anyone with that URL can fetch the feed, so treat it like a password.</p>
        </div>
      </SectionCard>
      <SectionCard title="Versioned route catalog" description="All routes are under /api/ecommerce/v1. The OpenAPI JSON is the machine-readable reference.">
        <div className="space-y-2">{routes.map((route) => <div key={`${route.group}-${route.method}-${route.path}`} className="grid gap-1 rounded-md border-b pb-2 text-sm sm:grid-cols-[145px_150px_minmax(0,1fr)]">
          <span className="text-xs font-medium text-muted-foreground">{route.group}</span><code className="text-xs font-semibold">{route.method}</code><div><code className="break-words text-primary">{route.path}</code><p className="mt-1 text-xs text-muted-foreground">{route.description}</p><details className="mt-2"><summary className="cursor-pointer text-xs text-primary">Authentication, parameters and schemas</summary><pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{JSON.stringify({ security: route.operation.security ?? ECOMMERCE_OPENAPI.security, parameters: route.operation.parameters ?? [], requestBody: route.operation.requestBody ?? null, responses: route.operation.responses ?? {} }, null, 2)}</pre></details></div>
        </div>)}</div>
      </SectionCard>
      <SectionCard title="Reusable OpenAPI schemas" description="Expand shared security, parameter and request/response schema definitions referenced by the route catalog.">
        <div className="space-y-3"><details><summary className="cursor-pointer text-sm font-medium">Security schemes</summary><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{JSON.stringify(ECOMMERCE_OPENAPI.components.securitySchemes, null, 2)}</pre></details><details><summary className="cursor-pointer text-sm font-medium">Parameters</summary><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{JSON.stringify(ECOMMERCE_OPENAPI.components.parameters, null, 2)}</pre></details><details><summary className="cursor-pointer text-sm font-medium">JSON schemas</summary><pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 text-xs">{JSON.stringify(ECOMMERCE_OPENAPI.components.schemas, null, 2)}</pre></details></div>
      </SectionCard>
      <SectionCard title="Order request example" description="The server derives prices, shipping, aggregate availability and the configured order store.">
        <pre className="overflow-auto rounded-lg bg-muted p-3 text-xs">{`POST /api/ecommerce/v1/orders
Authorization: Bearer <SITE_API_KEY>
Idempotency-Key: web-cart-2026-00001
Content-Type: application/json

{
  "items": [{ "stockItemId": "<published-stock-item-id>", "quantity": 1 }],
  "customerName": "Example Customer",
  "customerPhone": "01712345678",
  "deliveryAddress": "House 1, Road 1",
  "deliveryDistrict": "Dhaka",
  "paymentMethod": "COD"
}`}</pre>
      </SectionCard>
      <SectionCard title="Store, stock and order policy">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
          <li>Public availability is the sum of the <code>AVAILABLE</code> bucket across active stores associated with the site. No store IDs, per-store balances, booked stock, costs or ledger movements are returned.</li>
          <li>Every new order uses the one configured active order-creation store. Changing that store or the availability-store set affects future orders only; existing orders are unchanged.</li>
          <li>With <strong>Allow orders below aggregate Available stock</strong> turned off, checkout rejects quantities that exceed aggregate availability. When enabled, BMS’s existing order service decides reservation/Pre-order status; Ecommerce never writes inventory balances or bypasses stock policy. Customer responses map internal <code>PRE_ORDER</code> to <code>PROCESSING</code>.</li>
          <li>Catalogue prices and order totals are BDT. Shipping is configured by Bangladesh district; COD and bKash are the only supported payment methods, and bKash is listed only when enabled with complete credentials. Client-supplied prices and order-store selection are rejected.</li>
          <li>Idempotency is site-scoped and request-hash checked. Reusing a key with a different order request returns a conflict.</li>
        </ul>
      </SectionCard>
      <SectionCard title="Tracking and retries" description="Tracking configuration is in the site’s Tracking page.">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
          <li>Meta, Google and TikTok events use the configured provider credentials, toggles and whitelisted data mappings. Meta/TikTok email and phone values are normalized and SHA-256 hashed before delivery.</li>
          <li>Browser and server Purchase events should share a stable <code>event_id</code>. Ecommerce Purchase events are enqueued server-side after successful live orders; short-lived playground test credentials do not send live conversions.</li>
          <li>Webhook and provider-event retries run through <code>POST /api/ecommerce/v1/cron/tracking</code> with <code>Authorization: Bearer $ECOMMERCE_CRON_SECRET</code>. Retries are bounded and use expiring database leases; they do not change order state.</li>
        </ul>
      </SectionCard>
      <SectionCard title="Playground safety">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
          <li>A blank API-key field creates a five-minute, per-request test credential and removes it in a <code>finally</code> cleanup. The key is never stored as plaintext or encrypted copy.</li>
          <li>Test orders are marked <code>isTest</code>, still use the configured order store and real BMS reservation policy, and can affect real inventory. They do not send live Purchase conversions.</li>
          <li>Writes require confirmation. Customer/profile/address changes are real persistent data even when a test key is used. Pasted live keys retain their normal live effects.</li>
        </ul>
      </SectionCard>
    </div>
    <div className="space-y-4">
      <SectionCard title="Reference" description="Machine-readable contract.">
        <div className="space-y-3"><Link href="/api/ecommerce/v1/openapi.json" target="_blank" className="text-sm font-medium text-primary underline">Open OpenAPI 3.1 JSON</Link><p className="text-xs leading-relaxed text-muted-foreground">The contract documents route methods, security schemes, request shapes and the site-specific feed-token flow.</p></div>
      </SectionCard>
      <SectionCard title="Environment setup">
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground"><li><code>ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY</code>: 32-byte AES-256-GCM key for webhook and tracking-provider credentials.</li><li><code>ECOMMERCE_CRON_SECRET</code>: long random bearer secret for webhook and platform-event retry processing.</li><li>Back up the encryption key securely. Losing it makes stored webhook and tracking-provider secrets unrecoverable.</li></ul>
      </SectionCard>
      <SectionCard title="Limits and assumptions"><ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground"><li>Currency conversion and payment-provider capture/refund are not implemented.</li><li>Shipping supports district rates and a free-shipping threshold; courier rates are not inferred.</li><li>Browser CORS requires the exact origin in <code>API_CORS_ORIGINS</code>; CORS is not authentication.</li><li>Product feed tokens and cart/customer tokens are secrets. Do not put the site API key in a public storefront bundle.</li></ul></SectionCard>
    </div>
  </div>;
}
