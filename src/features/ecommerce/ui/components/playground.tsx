'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Copy, Play, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { generateIdempotencyKey } from '@/lib/utils';
import { getEcommercePlaygroundRoutes } from '@/features/ecommerce/domain/playground-catalog';
import { SectionCard } from '@/features/ecommerce/ui/components/admin-shared';
import { can } from '@/lib/auth/authorize';

/** API playground: route browser and request console. */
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
