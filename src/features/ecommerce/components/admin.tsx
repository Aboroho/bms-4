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
  retryEcommerceTrackingAction,
  revokeEcommerceCredentialAction,
  updateEcommerceProductsAction,
  updateEcommerceSiteAction,
  updateEcommerceStoresAction,
} from '@/features/ecommerce/actions';

type SiteSummary = { id: string; name: string; slug: string; publicBaseUrl: string | null; isActive: boolean; catalogMode: string; codEnabled: boolean; storeCount: number; credentialCount: number; createdAt: string };
type StoreOption = { id: string; name: string; code: string; type: string };
type SiteStore = { storeId: string; name: string; code: string; type: string; isActive: boolean; acceptsOrders: boolean; publishesInventory: boolean };
type ProductOption = { id: string; title: string; baseSku: string; productType: string; category: { name: string }; isPublished: boolean };
type Credential = { id: string; label: string; keyPrefix: string; scopes: unknown[]; isTest: boolean; expiresAt: string | null; revokedAt: string | null; lastUsedAt: string | null; createdAt: string };
type TrackingLog = { id: string; orderId: string; eventType: string; status: string; attempts: number; nextAttemptAt: string; lastHttpStatus: number | null; lastError: string | null; deliveredAt: string | null; createdAt: string };
type SiteDetail = {
  id: string;
  name: string;
  slug: string;
  publicBaseUrl: string | null;
  isActive: boolean;
  configuration: null | {
    defaultStoreId: string | null;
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
  const [defaultStoreId, setDefaultStoreId] = React.useState(config?.defaultStoreId ?? '');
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
        defaultStoreId: defaultStoreId || null, currency: 'BDT', codEnabled, guestCheckoutEnabled,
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
        <div className="space-y-1"><Label htmlFor="ecommerce-default-store">Default fulfilment store</Label><select id="ecommerce-default-store" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={defaultStoreId} onChange={(event) => setDefaultStoreId(event.target.value)}><option value="">Choose from configured order stores</option>{site.stores.filter((store) => store.acceptsOrders && store.isActive).map((store) => <option key={store.storeId} value={store.storeId}>{store.name} ({store.code})</option>)}</select></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-delivery-charge">Default delivery charge</Label><Input id="ecommerce-delivery-charge" inputMode="decimal" value={defaultDeliveryCharge} onChange={(event) => setDefaultDeliveryCharge(event.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-free-shipping">Free-shipping threshold (optional)</Label><Input id="ecommerce-free-shipping" inputMode="decimal" value={freeShippingThreshold} onChange={(event) => setFreeShippingThreshold(event.target.value)} /></div>
        <div className="space-y-1"><Label htmlFor="ecommerce-catalog-mode">Catalogue mode</Label><select id="ecommerce-catalog-mode" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={catalogMode} onChange={(event) => setCatalogMode(event.target.value as 'ALL_ACTIVE' | 'SELECTED')}><option value="ALL_ACTIVE">All active products (with site exclusions)</option><option value="SELECTED">Only selected products</option></select></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={codEnabled} onChange={(event) => setCodEnabled(event.target.checked)} />Cash on delivery enabled</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={guestCheckoutEnabled} onChange={(event) => setGuestCheckoutEnabled(event.target.checked)} />Guest checkout enabled</label>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="ecommerce-district-charges">District delivery charges (JSON object)</Label><Textarea id="ecommerce-district-charges" value={districtCharges} onChange={(event) => setDistrictCharges(event.target.value)} rows={5} spellCheck={false} className="font-mono text-xs" placeholder={'{\n  "Dhaka": "80.00",\n  "Chattogram": "120.00"\n}'} /><p className="text-xs text-muted-foreground">Example: {'{ "Dhaka": "80.00" }'}. District names are canonicalized and amounts must be non-negative.</p></div>
      </div>
    </SectionCard>
    <SectionCard title="Meta product feed" description="The feed emits a Meta Commerce-compatible CSV. The API-key-bound URL is listed in API docs; keep the key private.">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={metaFeedEnabled} onChange={(event) => setMetaFeedEnabled(event.target.checked)} />Enable Meta CSV feed</label>
        <div className="space-y-1"><Label htmlFor="meta-feed-title">Feed label (admin reference)</Label><Input id="meta-feed-title" value={metaFeedTitle} onChange={(event) => setMetaFeedTitle(event.target.value)} maxLength={150} /></div>
        <div className="space-y-1 sm:col-span-2"><Label htmlFor="meta-feed-description">Description (admin reference)</Label><Input id="meta-feed-description" value={metaFeedDescription} onChange={(event) => setMetaFeedDescription(event.target.value)} maxLength={500} /></div>
      </div>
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

export function EcommerceStoresForm({ siteId, stores, options }: { siteId: string; stores: SiteStore[]; options: StoreOption[] }) {
  const router = useRouter();
  const [pending, startTransition] = React.useTransition();
  const [selection, setSelection] = React.useState<Record<string, { selected: boolean; acceptsOrders: boolean; publishesInventory: boolean }>>(() => Object.fromEntries(options.map((store) => {
    const existing = stores.find((entry) => entry.storeId === store.id);
    return [store.id, { selected: Boolean(existing), acceptsOrders: existing?.acceptsOrders ?? true, publishesInventory: existing?.publishesInventory ?? true }];
  })));
  const save = () => startTransition(async () => {
    const payload = options.filter((store) => selection[store.id]?.selected).map((store) => ({ storeId: store.id, acceptsOrders: selection[store.id].acceptsOrders, publishesInventory: selection[store.id].publishesInventory }));
    const result = await updateEcommerceStoresAction({ siteId, stores: payload });
    if (!result.ok) { toast.error(actionError(result)); return; }
    toast.success('Store bindings saved.');
    router.refresh();
  });
  return <SectionCard title="Site store bindings" description="Only bound, active stores can appear in this site’s Available inventory. Order fulfilment and inventory publication are independent opt-ins.">
    {options.length ? <div className="space-y-2">
      {options.map((store) => {
        const value = selection[store.id] ?? { selected: false, acceptsOrders: false, publishesInventory: false };
        const update = (patch: Partial<typeof value>) => setSelection((current) => ({ ...current, [store.id]: { ...value, ...patch } }));
        return <div key={store.id} className="grid gap-2 rounded-lg border p-3 sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center">
          <label className="flex items-center gap-2 text-sm font-medium"><input type="checkbox" checked={value.selected} onChange={(event) => update({ selected: event.target.checked })} />{store.name}<Badge variant="outline">{store.code} · {store.type}</Badge></label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" disabled={!value.selected} checked={value.acceptsOrders} onChange={(event) => update({ acceptsOrders: event.target.checked })} />Accept orders</label>
          <label className="flex items-center gap-2 text-xs text-muted-foreground"><input type="checkbox" disabled={!value.selected} checked={value.publishesInventory} onChange={(event) => update({ publishesInventory: event.target.checked })} />Publish Available</label>
        </div>;
      })}
      <Button onClick={save} disabled={pending}>{pending ? 'Saving…' : 'Save store bindings'}</Button>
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
  { label: 'Read site config', method: 'GET', path: 'config', body: '' },
  { label: 'List products', method: 'GET', path: 'catalog/products?page=1&pageSize=20', body: '' },
  { label: 'Read inventory by SKU', method: 'GET', path: 'inventory/availability?sku=REPLACE-SKU', body: '' },
  { label: 'Quote cart', method: 'POST', path: 'cart/quote', body: '{\n  "items": [{ "stockItemId": "REPLACE-STOCK-ITEM-ID", "quantity": 1 }],\n  "deliveryDistrict": "Dhaka"\n}' },
  { label: 'Place a test COD order', method: 'POST', path: 'orders', body: '{\n  "items": [{ "stockItemId": "REPLACE-STOCK-ITEM-ID", "quantity": 1 }],\n  "customerName": "Playground Customer",\n  "customerPhone": "01712345678",\n  "deliveryAddress": "House 1, Road 1",\n  "deliveryDistrict": "Dhaka",\n  "paymentMethod": "COD"\n}' },
  { label: 'List customer orders', method: 'GET', path: 'orders?page=1&pageSize=20', body: '' },
  { label: 'Customer profile', method: 'GET', path: 'customers/me', body: '' },
  { label: 'Meta CSV feed', method: 'GET', path: 'feeds/meta', body: '' },
] as const;

export function EcommercePlayground({ siteId }: { siteId: string }) {
  const [pending, startTransition] = React.useTransition();
  const [selected, setSelected] = React.useState(0);
  const [method, setMethod] = React.useState<string>(PLAYGROUND_ROUTES[0].method);
  const [path, setPath] = React.useState<string>(PLAYGROUND_ROUTES[0].path);
  const [body, setBody] = React.useState<string>(PLAYGROUND_ROUTES[0].body);
  const [result, setResult] = React.useState<string>('');
  const [idempotencyKey, setIdempotencyKey] = React.useState('');
  const [useCustomerSession, setUseCustomerSession] = React.useState(true);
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
    if (method !== 'GET') {
      const confirmed = window.confirm(method === 'POST' && path.split('?')[0] === 'orders'
        ? 'This creates a TEST order. It is flagged as test data, but uses the real order policy and stock reservation path. Continue?'
        : `Send this ${method} request to the real site-bound Ecommerce API using the server-held test credential? Account and address writes are not sandboxed.`);
      if (!confirmed) return;
    }
    let parsedBody: unknown;
    if (body.trim()) {
      try { parsedBody = JSON.parse(body); } catch { return toast.error('Request body must be valid JSON.'); }
    }
    const key = method === 'POST' && path.split('?')[0] === 'orders' ? (idempotencyKey || `playground-${generateIdempotencyKey()}`) : undefined;
    if (key) setIdempotencyKey(key);
    startTransition(async () => {
      const response = await fetch('/api/ecommerce/v1/admin/playground', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ siteId, path, method, body: parsedBody, idempotencyKey: key, useCustomerSession }),
      });
      const payload = await response.json() as { ok?: boolean; data?: { status?: number; body?: unknown; customerSessionActive?: boolean }; error?: { message?: string } };
      if (!response.ok || !payload.ok) {
        setResult(JSON.stringify(payload, null, 2));
        toast.error(payload.error?.message ?? 'Playground request failed.');
        return;
      }
      setCustomerSessionActive(Boolean(payload.data?.customerSessionActive));
      setResult(JSON.stringify(payload.data, null, 2));
      toast.success(`API returned HTTP ${payload.data?.status ?? response.status}.`);
    });
  };

  return <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
    <SectionCard title="Versioned API test console" description="Requests are dispatched through the same versioned API handlers as storefront calls. The API key stays server-side; test orders carry an isTest flag.">
      <div className="space-y-3">
        <div className="space-y-1"><Label htmlFor="playground-example">Example operation</Label><select id="playground-example" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={String(selected)} onChange={(event) => choose(event.target.value)}>{PLAYGROUND_ROUTES.map((route, index) => <option key={`${route.method}-${route.path}`} value={index}>{route.method} /{route.path.split('?')[0]} — {route.label}</option>)}</select></div>
        <div className="grid gap-3 sm:grid-cols-[120px_1fr]"><div className="space-y-1"><Label htmlFor="playground-method">Method</Label><select id="playground-method" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={method} onChange={(event) => setMethod(event.target.value)}>{['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => <option key={value}>{value}</option>)}</select></div><div className="space-y-1"><Label htmlFor="playground-path">API path (relative to v1)</Label><Input id="playground-path" value={path} onChange={(event) => setPath(event.target.value)} spellCheck={false} className="font-mono text-xs" /></div></div>
        <div className="space-y-1"><Label htmlFor="playground-body">JSON body</Label><Textarea id="playground-body" value={body} onChange={(event) => setBody(event.target.value)} rows={10} spellCheck={false} className="font-mono text-xs" placeholder="{}" /></div>
        {method === 'POST' && path.split('?')[0] === 'orders' ? <div className="space-y-1"><Label htmlFor="playground-idempotency">Idempotency-Key</Label><Input id="playground-idempotency" value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} placeholder="Generated for each new test request" /></div> : null}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={useCustomerSession} onChange={(event) => setUseCustomerSession(event.target.checked)} />Use secure playground customer session{customerSessionActive ? ' (active)' : ''}</label>
        <div className="flex flex-wrap gap-2"><Button onClick={run} disabled={pending}><Play className="mr-2 size-4" />{pending ? 'Calling API…' : 'Send request'}</Button><Button type="button" variant="outline" onClick={() => { setResult(''); setIdempotencyKey(''); }}><RefreshCw className="mr-2 size-4" />Clear result/key</Button></div>
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/5 p-3 text-xs leading-relaxed text-muted-foreground"><strong className="text-foreground">Safety:</strong> writes require confirmation. The test credential and customer-session token are server-side/HttpOnly and never returned to the page. API response fields containing passwords or tokens are redacted. Test account/address changes persist, and a test order still follows real inventory reservation rules, so use a dedicated test store/item.</div>
      </div>
    </SectionCard>
    <SectionCard title="Response" description="HTTP status and the JSON/text response from the real versioned API handler.">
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

export function EcommerceApiDocs() {
  return <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
    <div className="space-y-4">
      <SectionCard title="Authentication and site isolation" description="Every request is bound to the site stored on its API credential. Do not send a siteId to select or authorize an API site.">
        <div className="space-y-3 text-sm leading-relaxed text-muted-foreground">
          <p>Use a site API credential in an HTTPS Bearer header. Credentials are shown once on creation and stored as a SHA-256 hash. Rotate/revoke them from the selected site’s API keys page. The versioned OpenAPI document is available at <code>/api/ecommerce/v1/openapi.json</code>.</p>
          <pre className="overflow-auto rounded-lg bg-muted p-3 text-xs text-foreground">{`curl -H "Authorization: Bearer <SITE_API_KEY>" \\\n  "https://bms.example.com/api/ecommerce/v1/catalog/products?page=1&pageSize=20"`}</pre>
          <p>Customer order/account routes additionally require <code>X-Ecommerce-Customer-Token</code> from register/login. Customer sessions are stored hashed, expire after 30 days, and are scoped to the same site as the API key.</p>
        </div>
      </SectionCard>
      <SectionCard title="Core routes" description="All JSON responses use { ok, data } or { ok: false, error }. Validation errors return fieldErrors.">
        <div className="space-y-3 text-sm">
          {[
            ['GET', '/config', 'Public checkout, shipping and store capabilities for the credential’s site.'],
            ['GET', '/catalog/products', 'Published active products and public variant prices.'],
            ['GET', '/inventory/availability?sku=…', 'Store-wise Available units only; no ledger buckets or costs.'],
            ['POST', '/cart/quote', 'Reprice items and quote shipping; availability is null when the chosen store does not publish inventory.'],
            ['POST', '/orders', 'COD order placement; requires Idempotency-Key. Server prices are authoritative.'],
            ['GET', '/orders', 'Account-owned order list; customer token required.'],
            ['POST', '/orders/{id}/cancel', 'Existing order cancellation policy; customer token and reason required.'],
            ['GET', '/orders/{id}/tracking', 'Customer-scoped public tracking data.'],
            ['POST', '/customers/register and /customers/login', 'Site-scoped password accounts and session tokens.'],
            ['GET', '/feeds/meta', 'Meta Commerce-compatible CSV; feed must be enabled on the selected site.'],
          ].map(([method, path, description]) => <div key={`${method}-${path}`} className="grid gap-1 border-b pb-2 sm:grid-cols-[90px_250px_1fr]"><code className="font-semibold">{method}</code><code className="text-primary">{path}</code><span className="text-muted-foreground">{description}</span></div>)}
        </div>
      </SectionCard>
      <SectionCard title="Order request example" description="Do not submit prices or a site ID. The API derives prices, delivery charge, fulfillment store and site ownership server-side.">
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
      <SectionCard title="Order, inventory and test safety">
        <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-muted-foreground">
          <li>Order writes call the existing order creation service and transaction; reservations and stock movements remain the canonical ledger writer’s responsibility.</li>
          <li>Site stores determine which fulfilment stores may be selected. Inventory reads expose only the Available bucket for stores with “Publish Available” enabled.</li>
          <li>Idempotency is site-scoped and request-hash checked. Reusing a key with a different request returns a conflict.</li>
          <li>Test credentials create orders flagged as test; they still use the real order policy and can reserve stock. Use a dedicated test store/item.</li>
          <li>Tracking webhooks use a transactional outbox. Configure a POST cron call to <code>/api/ecommerce/v1/cron/tracking</code> with <code>Authorization: Bearer $ECOMMERCE_CRON_SECRET</code>. Only public HTTPS port 443 targets are accepted; DNS answers are rechecked and pinned before delivery, and redirects are not followed.</li>
          <li>Webhook deliveries are at-least-once after process crashes. Use each payload’s stable <code>eventId</code> to deduplicate; expiring database leases prevent overlapping cron calls from claiming the same active delivery.</li>
        </ul>
      </SectionCard>
    </div>
    <div className="space-y-4">
      <SectionCard title="Reference" description="Machine-readable contract.">
        <div className="space-y-3"><Link href="/api/ecommerce/v1/openapi.json" target="_blank" className="text-sm font-medium text-primary underline">Open OpenAPI 3.1 JSON</Link><p className="text-xs leading-relaxed text-muted-foreground">This route documents all versioned public endpoints. API credentials are not embedded in docs or examples.</p></div>
      </SectionCard>
      <SectionCard title="Environment setup">
        <ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground"><li><code>ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY</code>: 32-byte AES-256-GCM key for encrypted test credential copies and tracking webhook secrets.</li><li><code>ECOMMERCE_CRON_SECRET</code>: long random bearer secret for the retry endpoint.</li><li>Back up the encryption key securely. Losing it makes stored webhook secrets and server-side playground credentials unrecoverable.</li></ul>
      </SectionCard>
      <SectionCard title="Limits and assumptions"><ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground"><li>All storefront prices use BDT, matching the existing BMS catalogue and order invoices; currency conversion is not implemented.</li><li>Checkout supports cash on delivery only; no payment-provider capture or refund API is configured.</li><li>Shipping is district-rate plus optional free-shipping threshold; zone-specific courier carrier integrations are not inferred.</li><li>Meta feed is API-key authenticated, so use an integration/proxy that supplies the site key; no credential is placed in a public query string.</li><li>Tracking retries are request-triggered, bounded to 100 records per cron call, and do not require a worker.</li></ul></SectionCard>
    </div>
  </div>;
}
