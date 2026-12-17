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
import {
  createEcommerceSiteAction,
  issueEcommerceCredentialAction,
  issueEcommerceFeedTokenAction,
  previewEcommerceTrackingMappingAction,
  retryEcommerceTrackingAction,
  retryEcommerceTrackingEventAction,
  revokeEcommerceCredentialAction,
  testEcommerceTrackingProviderAction,
  updateEcommerceTrackingSettingsAction,
  updateEcommerceProductsAction,
  updateEcommerceSiteAction,
  updateEcommerceStoresAction,
} from '@/features/ecommerce/actions';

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
};
type EcommerceTrackingEventLog = { id: string; platform: string; eventName: string; eventId: string; status: string; attempts: number; nextAttemptAt: string; lastHttpStatus: number | null; lastError: string | null; deliveredAt: string | null; createdAt: string };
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

function SectionCard({ title, description, children }: { title: string; description?: string; children: React.ReactNode }) {
  return <Card><CardHeader><CardTitle className="text-base">{title}</CardTitle>{description ? <CardDescription>{description}</CardDescription> : null}</CardHeader><CardContent>{children}</CardContent></Card>;
}

export function EcommerceSiteList({ sites, canManage }: { sites: SiteSummary[]; canManage: boolean }) {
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

  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
    <div className="space-y-3">
      {sites.length ? sites.map((site) => <Link href={`/ecommerce/${site.id}`} key={site.id} className="block rounded-xl border bg-card p-4 transition hover:border-primary/50 hover:shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0"><div className="flex flex-wrap items-center gap-2"><h2 className="font-semibold">{site.name}</h2><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge></div><p className="mt-1 text-sm text-muted-foreground">/{site.slug}{site.publicBaseUrl ? ` · ${site.publicBaseUrl}` : ''}</p></div>
          <span className="text-xs text-muted-foreground">{site.catalogMode === 'SELECTED' ? 'Selected catalogue' : 'All active products'} · COD {site.codEnabled ? 'on' : 'off'}</span>
        </div>
        <div className="mt-3 flex flex-wrap gap-4 text-xs text-muted-foreground"><span>{site.storeCount} store(s)</span><span>{site.credentialCount} credential(s)</span><span>Created {new Date(site.createdAt).toLocaleDateString()}</span></div>
      </Link>) : <div className="rounded-xl border border-dashed p-8 text-center text-sm text-muted-foreground">No Ecommerce sites yet. Create a site to start configuring an isolated storefront.</div>}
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

export function EcommerceSiteNav({ site, canManage, canKeys, canPlayground, canTracking }: { site: Pick<SiteDetail, 'id' | 'name' | 'isActive'>; canManage: boolean; canKeys: boolean; canPlayground: boolean; canTracking: boolean }) {
  const base = `/ecommerce/${site.id}`;
  const links: Array<[string, string]> = [['Overview', base]];
  if (canManage) links.push(['Configuration', `${base}/config`], ['Stores', `${base}/stores`], ['Catalogue', `${base}/catalog`]);
  if (canKeys) links.push(['API keys', `${base}/keys`]);
  if (canPlayground) links.push(['Playground', `${base}/playground`]);
  if (canTracking) links.push(['Tracking', `${base}/tracking`]);
  return <div className="space-y-3">
    <div className="flex flex-wrap items-center gap-2"><Badge variant={site.isActive ? 'default' : 'secondary'}>{site.isActive ? 'Active' : 'Inactive'}</Badge><span className="text-sm text-muted-foreground">{site.name}</span></div>
    <nav aria-label="Ecommerce site sections" className="scrollbar-thin -mx-1 flex gap-1 overflow-x-auto px-1 pb-1"><div className="flex gap-1 rounded-xl border bg-muted/60 p-1">
      {links.map(([label, href]) => <Link key={href} href={href} className="shrink-0 rounded-lg px-3 py-2 text-sm font-medium text-muted-foreground transition hover:bg-card hover:text-foreground">{label}</Link>)}
    </div></nav>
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
  const [defaultDeliveryCharge, setDefaultDeliveryCharge] = React.useState(config?.defaultDeliveryCharge ?? '0.00');
  const [freeShippingThreshold, setFreeShippingThreshold] = React.useState(config?.freeShippingThreshold ?? '');
  const [catalogMode, setCatalogMode] = React.useState(config?.catalogMode ?? 'ALL_ACTIVE');
  const [metaFeedEnabled, setMetaFeedEnabled] = React.useState(config?.metaFeedEnabled ?? false);
  const [metaFeedTitle, setMetaFeedTitle] = React.useState(config?.metaFeedTitle ?? '');
  const [metaFeedDescription, setMetaFeedDescription] = React.useState(config?.metaFeedDescription ?? '');
  const [trackingWebhookUrl, setTrackingWebhookUrl] = React.useState(config?.trackingWebhookUrl ?? '');
  const [trackingWebhookSecret, setTrackingWebhookSecret] = React.useState('');
  const [clearTrackingSecret, setClearTrackingSecret] = React.useState(false);
  const initialRules = config?.shippingRules && typeof config.shippingRules === 'object' ? (config.shippingRules as { districtCharges?: unknown }).districtCharges : {};
  const [districtCharges, setDistrictCharges] = React.useState(JSON.stringify(initialRules ?? {}, null, 2));

  const save = (event: React.FormEvent) => {
    event.preventDefault();
    let parsedDistrictCharges: unknown;
    try { parsedDistrictCharges = JSON.parse(districtCharges || '{}'); } catch { return toast.error('District charges must be valid JSON.'); }
    if (!parsedDistrictCharges || typeof parsedDistrictCharges !== 'object' || Array.isArray(parsedDistrictCharges)) return toast.error('District charges must be a JSON object of district names and amounts.');
    startTransition(async () => {
      const payload = {
        siteId: site.id, name, publicBaseUrl: baseUrl || null, isActive,
        orderStoreId: orderStoreId || null, allowLowStockOrders, currency: 'BDT', codEnabled, guestCheckoutEnabled,
        defaultDeliveryCharge, freeShippingThreshold: freeShippingThreshold || null, catalogMode, metaFeedEnabled,
        metaFeedTitle: metaFeedTitle || null, metaFeedDescription: metaFeedDescription || null,
        trackingWebhookUrl: trackingWebhookUrl || null,
        shippingRules: { districtCharges: parsedDistrictCharges as Record<string, string> },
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
    <SectionCard title="Checkout and shipping" description="Shipping rules are site-specific. Checkout prices are read from the current catalogue; payment method is COD only.">
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1"><Label htmlFor="ecommerce-order-store">Order-creation store</Label><select id="ecommerce-order-store" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={orderStoreId} onChange={(event) => setOrderStoreId(event.target.value)}><option value="">Not configured — orders are blocked</option>{site.stores.filter((store) => store.isActive).map((store) => <option key={store.storeId} value={store.storeId}>{store.name} ({store.code})</option>)}</select><p className="text-xs text-muted-foreground">Exactly one associated store is used for every new order. Existing orders are unchanged.</p></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-delivery-charge">Default delivery charge</Label><Input id="ecommerce-delivery-charge" inputMode="decimal" value={defaultDeliveryCharge} onChange={(event) => setDefaultDeliveryCharge(event.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-free-shipping">Free-shipping threshold (optional)</Label><Input id="ecommerce-free-shipping" inputMode="decimal" value={freeShippingThreshold} onChange={(event) => setFreeShippingThreshold(event.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-catalog-mode">Catalogue mode</Label><select id="ecommerce-catalog-mode" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={catalogMode} onChange={(event) => setCatalogMode(event.target.value as 'ALL_ACTIVE' | 'SELECTED')}><option value="ALL_ACTIVE">All active products (with site exclusions)</option><option value="SELECTED">Only selected products</option></select></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={codEnabled} onChange={(event) => setCodEnabled(event.target.checked)} />Cash on delivery enabled</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={guestCheckoutEnabled} onChange={(event) => setGuestCheckoutEnabled(event.target.checked)} />Guest checkout enabled</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowLowStockOrders} onChange={(event) => setAllowLowStockOrders(event.target.checked)} />Allow orders below aggregate Available stock</label>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="ecommerce-district-charges">District delivery charges (JSON object)</Label><Textarea id="ecommerce-district-charges" value={districtCharges} onChange={(event) => setDistrictCharges(event.target.value)} rows={5} spellCheck={false} className="font-mono text-xs" placeholder={'{\n  "Dhaka": "80.00",\n  "Chattogram": "120.00"\n}'} /><p className="text-xs text-muted-foreground">Example: {'{ "Dhaka": "80.00" }'}. District names are canonicalized and amounts must be non-negative.</p></div>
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

const PLAYGROUND_ROUTES = [
  { label: 'Read site config', method: 'GET', path: 'site', body: '' },
  { label: 'List categories', method: 'GET', path: 'catalog/categories', body: '' },
  { label: 'List products', method: 'GET', path: 'catalog/products?page=1&pageSize=20', body: '' },
  { label: 'Read aggregate inventory by SKU', method: 'GET', path: 'inventory/availability?sku=REPLACE-SKU', body: '' },
  { label: 'Quote cart', method: 'POST', path: 'cart/quote', body: '{\n  "items": [{ "stockItemId": "REPLACE-STOCK-ITEM-ID", "quantity": 1 }],\n  "deliveryDistrict": "Dhaka"\n}' },
  { label: 'Register customer', method: 'POST', path: 'customers/register', body: '{\n  "name": "Playground Customer",\n  "email": "customer@example.test",\n  "phone": "01712345678",\n  "password": "ChangeThisPassword123"\n}' },
  { label: 'Customer login', method: 'POST', path: 'customers/login', body: '{\n  "login": "customer@example.test",\n  "password": "ChangeThisPassword123"\n}' },
  { label: 'Place an order', method: 'POST', path: 'orders', body: '{\n  "items": [{ "stockItemId": "REPLACE-STOCK-ITEM-ID", "quantity": 1 }],\n  "customerName": "Playground Customer",\n  "customerPhone": "01712345678",\n  "deliveryAddress": "House 1, Road 1",\n  "deliveryDistrict": "Dhaka",\n  "paymentMethod": "COD"\n}' },
  { label: 'Customer profile', method: 'GET', path: 'customers/me', body: '' },
  { label: 'Record a tracking event', method: 'POST', path: 'tracking/events', body: '{\n  "platform": "meta",\n  "event_name": "PageView",\n  "event_id": "browser-generated-shared-event-id",\n  "page_url": "https://shop.example.test/"\n}' },
] as const;

export function EcommercePlayground({ siteId }: { siteId: string }) {
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState(0);
  const [method, setMethod] = React.useState<string>(PLAYGROUND_ROUTES[0].method);
  const [path, setPath] = React.useState<string>(PLAYGROUND_ROUTES[0].path);
  const [body, setBody] = React.useState<string>(PLAYGROUND_ROUTES[0].body);
  const [result, setResult] = React.useState<string>('');
  const [idempotencyKey, setIdempotencyKey] = React.useState('');
  const [apiKey, setApiKey] = React.useState('');
  const [showApiKey, setShowApiKey] = React.useState(false);
  const [customerToken, setCustomerToken] = React.useState('');
  const [showCustomerToken, setShowCustomerToken] = React.useState(false);
  const [customerSessionActive, setCustomerSessionActive] = React.useState(false);
  const choose = (value: string) => {
    const index = Number(value);
    setSelected(index);
    const route = PLAYGROUND_ROUTES[index];
    setMethod(route.method);
    setPath(route.path);
    setBody(route.body);
    setResult('');
  };
  const run = () => {
    const routePath = path.split('?')[0];
    const isOrderCreate = ['orders', 'checkout'].includes(routePath) && method === 'POST';
    const usesTemporaryTestKey = !apiKey.trim();
    if (method !== 'GET') {
      const message = isOrderCreate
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
    const key = isOrderCreate ? (idempotencyKey || `playground-${generateIdempotencyKey()}`) : undefined;
    if (key) setIdempotencyKey(key);
    startTransition(async () => {
      const response = await fetch('/api/ecommerce/v1/admin/playground', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          siteId, path, method, body: parsedBody, idempotencyKey: key,
          apiKey: apiKey.trim() || undefined,
          customerToken: customerToken.trim() || undefined,
          confirmedWrite: method !== 'GET',
        }),
      });
      const payload = await response.json() as { ok?: boolean; data?: { status?: number; body?: unknown; customerToken?: string | null; customerSessionActive?: boolean; usedTemporaryTestCredential?: boolean }; error?: { message?: string } };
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
        <div className="space-y-1"><Label htmlFor="playground-example">Example operation</Label><select id="playground-example" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={String(selected)} onChange={(event) => choose(event.target.value)}>{PLAYGROUND_ROUTES.map((route, index) => <option key={`${route.method}-${route.path}`} value={index}>{route.method} /{route.path.split('?')[0]} — {route.label}</option>)}</select></div>
        <div className="grid gap-3 sm:grid-cols-[120px_1fr]"><div className="space-y-1"><Label htmlFor="playground-method">Method</Label><select id="playground-method" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={method} onChange={(event) => setMethod(event.target.value)}>{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => <option key={value}>{value}</option>)}</select></div><div className="space-y-1"><Label htmlFor="playground-path">API path (relative to v1)</Label><Input id="playground-path" value={path} onChange={(event) => setPath(event.target.value)} spellCheck={false} className="font-mono text-xs" /></div></div>
        <div className="space-y-1"><Label htmlFor="playground-body">JSON body</Label><Textarea id="playground-body" value={body} onChange={(event) => setBody(event.target.value)} rows={10} spellCheck={false} className="font-mono text-xs" placeholder="{}" /></div>
        {method === 'POST' && ['orders', 'checkout'].includes(path.split('?')[0]) ? <div className="space-y-1"><Label htmlFor="playground-idempotency">Idempotency-Key</Label><Input id="playground-idempotency" value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} placeholder="Generated for each new test request" /></div> : null}
        <div className="flex flex-wrap gap-2"><Button onClick={run} disabled={pending}><Play className="mr-2 size-4" />{pending ? 'Calling API…' : 'Send request'}</Button><Button type="button" variant="outline" onClick={() => { setResult(''); setIdempotencyKey(''); setApiKey(''); setCustomerToken(''); setCustomerSessionActive(false); }}><RefreshCw className="mr-2 size-4" />Clear result and credentials</Button></div>
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs leading-relaxed text-muted-foreground"><strong className="text-foreground">Safety:</strong> every write requires confirmation. Blank-key orders use a short-lived test credential and are marked test; they still follow real order/store/inventory policy. Pasted keys use their real authorization and may create live orders. Request history and cURL snippets are not retained or generated.</div>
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

const TRACKING_EVENTS = ['PageView', 'ViewContent', 'Search', 'AddToCart', 'InitiateCheckout', 'AddPaymentInfo', 'Purchase', 'Lead', 'CompleteRegistration'] as const;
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
  const routes: Array<{ group: string; method: string; path: string; description: string }> = [
    { group: 'System and storefront', method: 'GET', path: '/health · /site · /config', description: 'Credential-bound health and public checkout configuration; /config is an alias for /site.' },
    { group: 'System and storefront', method: 'GET', path: '/locations?district=…', description: 'Bangladesh divisions, districts and upazilas.' },
    { group: 'Catalogue', method: 'GET', path: '/catalog/categories · /catalog/brands', description: 'Site-published categories and brands.' },
    { group: 'Catalogue', method: 'GET', path: '/catalog/products', description: 'Paged catalogue with query, category, brand, featured, stock, price and sort filters.' },
    { group: 'Catalogue', method: 'GET', path: '/catalog/products/{id-or-slug} · /related', description: 'Product detail and related published products.' },
    { group: 'Catalogue', method: 'GET', path: '/catalog/search/suggestions?q=…', description: 'Site-scoped product suggestions.' },
    { group: 'Inventory', method: 'GET', path: '/inventory/availability?sku=…', description: 'Aggregate AVAILABLE quantity for one published variant.' },
    { group: 'Inventory', method: 'POST', path: '/inventory/availability/bulk', description: 'Aggregate availability for up to 100 stock item IDs or SKUs.' },
    { group: 'Carts and checkout', method: 'POST', path: '/carts', description: 'Create a site cart and one-time cart token.' },
    { group: 'Carts and checkout', method: 'GET · PATCH · DELETE', path: '/carts/{cartId}', description: 'Read, update or delete a cart; send X-Ecommerce-Cart-Token.' },
    { group: 'Carts and checkout', method: 'POST', path: '/carts/{cartId}/validate · /coupon', description: 'Revalidate current prices/stock or apply a valid coupon.' },
    { group: 'Carts and checkout', method: 'DELETE', path: '/carts/{cartId}/coupon', description: 'Remove a cart coupon.' },
    { group: 'Carts and checkout', method: 'POST', path: '/carts/{cartId}/merge', description: 'Merge a guest cart into the signed-in customer cart; customer and cart tokens required.' },
    { group: 'Carts and checkout', method: 'POST', path: '/cart/quote · /checkout/quote · /checkout/validate', description: 'Reprice current items, aggregate stock, shipping and coupons.' },
    { group: 'Carts and checkout', method: 'GET · POST', path: '/coupons · /coupons/validate', description: 'List public coupons and validate a code against a subtotal.' },
    { group: 'Shipping and payment', method: 'GET · POST', path: '/shipping/methods · /shipping/quote', description: 'Read shipping rules or quote a Bangladesh district.' },
    { group: 'Shipping and payment', method: 'GET', path: '/payments/methods', description: 'List enabled methods (currently COD only).' },
    { group: 'Orders', method: 'POST', path: '/orders · /checkout', description: 'Create an idempotent Website order; the order store is selected by site configuration.' },
    { group: 'Orders', method: 'GET', path: '/orders · /orders/{orderId}', description: 'List/read orders belonging to the authenticated site customer.' },
    { group: 'Orders', method: 'POST · GET', path: '/orders/{orderId}/cancel · /tracking', description: 'Request cancellation under BMS transitions or read customer tracking.' },
    { group: 'Orders', method: 'GET', path: '/orders/track · /tracking/guest · /tracking/orders/{code}', description: 'Guest order tracking by order code and customer phone.' },
    { group: 'Customer accounts', method: 'POST', path: '/customers/register · /login · /logout', description: 'Site-scoped account registration and session management; /customers/auth/register and /login are aliases.' },
    { group: 'Customer accounts', method: 'GET · PATCH', path: '/customers/me', description: 'Read or update the signed-in customer profile.' },
    { group: 'Customer accounts', method: 'POST · GET · PUT · DELETE', path: '/customers/me/password · /addresses', description: 'Change password and manage up to ten owned addresses.' },
    { group: 'Tracking', method: 'POST', path: '/tracking/events · /tracking/events/batch', description: 'Queue deduplicated Meta, Google or TikTok events; batch accepts up to 100.' },
    { group: 'Meta feed', method: 'GET', path: '/feeds/meta', description: 'Download CSV using the dedicated feed token in ?token=… or X-Ecommerce-Feed-Token.' },
    { group: 'Reference', method: 'GET', path: '/openapi.json', description: 'Public OpenAPI 3.1 contract; no API key required.' },
  ];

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
          <span className="text-xs font-medium text-muted-foreground">{route.group}</span><code className="text-xs font-semibold">{route.method}</code><div><code className="break-words text-primary">{route.path}</code><p className="mt-1 text-xs text-muted-foreground">{route.description}</p></div>
        </div>)}</div>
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
          <li>Catalogue prices and order totals are BDT. Shipping is configured by Bangladesh district, COD is the only payment method, and the API ignores no client-supplied price or store selection because those fields are rejected.</li>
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
