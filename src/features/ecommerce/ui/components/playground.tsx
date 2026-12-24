'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Copy, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { generateIdempotencyKey } from '@/lib/utils';
import {
  ECOMMERCE_PLAYGROUND_BASE_PATH,
  PLAYGROUND_PLACEHOLDER_PREFIX,
  getEcommercePlaygroundRoutes,
  type EcommercePlaygroundRoute,
} from '@/features/ecommerce/domain/playground-catalog';
import { SectionCard } from '@/features/ecommerce/ui/components/admin-shared';

/**
 * The Ecommerce API playground console.
 *
 * The operation list, the auth model, the required scopes, the request fields,
 * the request template and the expected response are all derived from the single
 * canonical route contract — there is no hand-maintained endpoint list here.
 */

const PLAYGROUND_ROUTES = getEcommercePlaygroundRoutes();

const AUTH_LABELS: Record<string, string> = {
  apiKey: 'Site API key',
  apiKeyCustomer: 'Site API key + customer session',
  publicTracking: 'Public browser tracking key',
  feedToken: 'Feed token',
  provider: 'Payment provider callback',
  none: 'Public — no credential',
};

function authLabel(auth: string) {
  return AUTH_LABELS[auth] ?? auth;
}

/** Placeholder tokens that must be replaced before a request can succeed. */
function placeholdersIn(text: string): string[] {
  const matches = text.match(/REPLACE_WITH_[A-Z0-9_]+/g) ?? [];
  return [...new Set(matches)];
}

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
  const [bodyError, setBodyError] = React.useState<string | null>(null);

  const selectedRoute: EcommercePlaygroundRoute | undefined = PLAYGROUND_ROUTES.find((route) => route.id === selected);

  const choose = (routeId: string) => {
    const route = PLAYGROUND_ROUTES.find((candidate) => candidate.id === routeId);
    if (!route) return;
    setSelected(route.id);
    setMethod(route.method);
    setPath(route.path);
    setBody(route.body);
    setResult('');
    setBodyError(null);
    setCurlCommand('');
  };

  const filteredRoutes = PLAYGROUND_ROUTES.filter((route) => `${route.tag} ${route.method} ${route.path} ${route.summary}`.toLowerCase().includes(search.toLowerCase()));
  const groupedRoutes = filteredRoutes.reduce<Record<string, EcommercePlaygroundRoute[]>>((groups, route) => {
    (groups[route.tag] ??= []).push(route);
    return groups;
  }, {});

  const requiredHeaders = (route: EcommercePlaygroundRoute | undefined) => (route?.parameters ?? []).filter((parameter) => parameter.in === 'header');
  const pathParams = (route: EcommercePlaygroundRoute | undefined) => (route?.parameters ?? []).filter((parameter) => parameter.in === 'path');
  const queryParams = (route: EcommercePlaygroundRoute | undefined) => (route?.parameters ?? []).filter((parameter) => parameter.in === 'query');
  const requiredQueryParams = queryParams(selectedRoute).filter((parameter) => parameter.required);

  const activePlaceholders = [...new Set([...placeholdersIn(path), ...placeholdersIn(body)])];
  const usesTemporaryTestKey = !apiKey.trim();
  const confirmationRequired = method !== 'GET' || Boolean(selectedRoute?.requiresConfirmation);

  const validateBody = (): unknown | undefined => {
    if (!body.trim()) {
      if (selectedRoute?.fields.some((field) => field.required)) {
        setBodyError('This operation requires a JSON request body.');
        toast.error('This operation requires a JSON request body.');
        return undefined;
      }
      return undefined;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch (error) {
      setBodyError(`The body is not valid JSON: ${error instanceof Error ? error.message : 'parse error'}`);
      toast.error('Request body must be valid JSON.');
      return undefined;
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      setBodyError('The request body must be a JSON object.');
      toast.error('The request body must be a JSON object.');
      return undefined;
    }
    if (selectedRoute?.fields.length) {
      const known = new Map(selectedRoute.fields.map((field) => [field.name, field]));
      const record = parsed as Record<string, unknown>;
      const unknownFields = Object.keys(record).filter((key) => !known.has(key));
      const missing = selectedRoute.fields.filter((field) => field.required && (record[field.name] === undefined || record[field.name] === null || record[field.name] === '')).map((field) => field.name);
      const problems = [
        ...unknownFields.map((key) => `Unknown field “${key}”.`),
        ...missing.map((key) => `Required field “${key}” is missing.`),
      ];
      if (problems.length) {
        setBodyError(problems.join(' '));
        toast.error('The body does not match this operation’s schema. See the note under the body field.');
        return undefined;
      }
    }
    setBodyError(null);
    return parsed;
  };

  const run = () => {
    const routePath = path.split('?')[0];
    const isOrderCreate = ['orders', 'checkout'].includes(routePath) && method === 'POST';
    const isBkashCreate = routePath === 'payments/bkash' && method === 'POST';
    const hasIdempotency = Boolean(selectedRoute?.requiresIdempotencyKey) || requiredHeaders(selectedRoute).some((parameter) => parameter.name.toLowerCase() === 'idempotency-key');
    const usesTestApiKey = usesTemporaryTestKey || apiKey.trim().startsWith('ec_test_');

    if (selectedRoute?.unavailableWithTestCredential && usesTestApiKey) {
      toast.error(`${selectedRoute.id} cannot be run with a temporary test credential. Paste a live API key for this site instead — the request will then act on live data with that key’s real permissions.`);
      return;
    }
    if (selectedRoute?.auth === 'none' && (apiKey.trim() || customerToken.trim() || publicTrackingKey.trim() || feedToken.trim())) {
      toast.error('This operation is public and takes no credential. Clear the credential fields first.');
      return;
    }
    if (isBkashCreate && usesTestApiKey) {
      toast.error('bKash checkout cannot use a temporary or site TEST API key. Paste a site LIVE API key and use bKash sandbox credentials with a test wallet unless a live charge is intended.');
      return;
    }
    if (activePlaceholders.length) {
      toast.error(`Replace the placeholder values first: ${activePlaceholders.join(', ')}.`);
      return;
    }
    if (selectedRoute?.auth === 'feedToken' && !feedToken.trim()) {
      toast.error('This operation needs the site feed token in the dedicated field.');
      return;
    }
    if (selectedRoute?.originChecked && !storefrontOrigin.trim()) {
      toast.error('This operation checks the storefront Origin. Enter the site’s storefront origin.');
      return;
    }

    const parsedBody = validateBody();
    if (parsedBody === undefined && body.trim()) return;

    if (confirmationRequired) {
      const message = isBkashCreate
        ? 'This uses the pasted site API key and starts a real bKash provider checkout in its configured environment. It can create an order and charge a customer. Use only sandbox credentials/test wallet unless a live charge is intended. Continue?'
        : selectedRoute?.auth === 'provider'
          ? 'This provider callback can execute or query the gateway and settle or update a real payment. Continue only when deliberately replaying a valid callback against the configured environment.'
          : isOrderCreate
            ? usesTemporaryTestKey
              ? 'This creates a TEST order using a short-lived site test credential. The order is marked as test data but uses the real configured order store and reservation policy, so it can reduce real available stock. Continue?'
              : 'This request uses the pasted API key. If it is a live key, this can create a live order and affect real inventory. Continue?'
            : `Send this ${method} request to the real API for this site? Customer, catalogue and content writes are not sandboxed.${usesTemporaryTestKey ? ' A short-lived test API key will be used — it does not isolate the request from live data.' : ''}`;
      if (!window.confirm(message)) return;
    }

    let customHeaders: Record<string, string>;
    try { customHeaders = JSON.parse(requestHeaders) as Record<string, string>; } catch { return toast.error('Additional headers must be a valid JSON object.'); }
    if (!customHeaders || Array.isArray(customHeaders) || typeof customHeaders !== 'object' || Object.entries(customHeaders).some(([name, value]) => !['if-match', 'if-none-match', 'accept-language', 'x-requested-with'].includes(name.toLowerCase()) || typeof value !== 'string')) {
      return toast.error('Only If-Match, If-None-Match, Accept-Language and X-Requested-With additional headers are allowed.');
    }

    const redactBody = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(redactBody);
      if (!value || typeof value !== 'object') return value;
      return Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([name, item]) => [
        name,
        /token|password|secret|authorization|api.?key|phone|email|address|customer|visitor|session|page.?url|referrer|signature/i.test(name) ? '<REDACTED>' : redactBody(item),
      ]));
    };
    const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
    const curlHeaders: string[] = [];
    if (selectedRoute && selectedRoute.auth !== 'none' && selectedRoute.auth !== 'provider') curlHeaders.push('Authorization: Bearer <API_KEY>');
    if (customerToken.trim()) curlHeaders.push('X-Ecommerce-Customer-Token: <CUSTOMER_TOKEN>');
    if (publicTrackingKey.trim()) curlHeaders.push('X-Ecommerce-Public-Tracking-Key: <PUBLIC_TRACKING_KEY>');
    if (feedToken.trim()) curlHeaders.push('X-Ecommerce-Feed-Token: <FEED_TOKEN>');
    if (storefrontOrigin.trim()) curlHeaders.push(`Origin: ${storefrontOrigin.trim()}`);
    const key = hasIdempotency ? (idempotencyKey || `playground-${generateIdempotencyKey()}`) : undefined;
    if (key) curlHeaders.push('Idempotency-Key: <IDEMPOTENCY_KEY>');
    for (const [name, value] of Object.entries(customHeaders)) curlHeaders.push(`${name}: ${value}`);
    if (parsedBody !== undefined) curlHeaders.push('Content-Type: application/json');
    const curlUrl = new URL(`${ECOMMERCE_PLAYGROUND_BASE_PATH}/${path}`, window.location.origin);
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
      const payload = await response.json() as {
        ok?: boolean;
        data?: {
          status?: number;
          headers?: Record<string, string | null>;
          body?: unknown;
          customerToken?: string | null;
          customerSessionActive?: boolean;
          usedTemporaryTestCredential?: boolean;
          temporaryCredentialNotice?: string | null;
          operation?: { id: string; auth: string; scopes: string[]; stateChanging: boolean };
        };
        error?: { message?: string; fieldErrors?: Record<string, string[]> };
      };
      if (!response.ok || !payload.ok) {
        setResult(JSON.stringify(payload, null, 2));
        const detail = payload.error?.fieldErrors ? Object.entries(payload.error.fieldErrors).map(([field, messages]) => `${field}: ${messages.join(' ')}`).join(' · ') : '';
        toast.error(`${payload.error?.message ?? 'Playground request failed.'}${detail ? ` ${detail}` : ''}`);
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
        operation: payload.data?.operation,
        status: payload.data?.status,
        headers: payload.data?.headers,
        usedTemporaryTestCredential: payload.data?.usedTemporaryTestCredential,
        temporaryCredentialNotice: payload.data?.temporaryCredentialNotice,
        customerSessionActive: payload.data?.customerSessionActive,
        body: payload.data?.body,
      }, null, 2));
      toast.success(`API returned HTTP ${payload.data?.status ?? response.status}.`);
    });
  };

  return <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
    <SectionCard title="Request console" description="Every operation, its auth model, its required scopes and its request template come from the canonical API contract. Credentials exist only in this page’s memory.">
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor="playground-search">Search supported operations</Label>
          <Input id="playground-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search route, method, group or description" />
        </div>
        <div className="space-y-1">
          <Label htmlFor="playground-example">Operation ({PLAYGROUND_ROUTES.length} supported)</Label>
          <select id="playground-example" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={selected} onChange={(event) => choose(event.target.value)}>
            {Object.entries(groupedRoutes).map(([tag, routes]) => <optgroup key={tag} label={tag}>
              {routes.map((route) => <option key={route.id} value={route.id}>{route.method} /{route.path} — {route.summary}</option>)}
            </optgroup>)}
          </select>
          {filteredRoutes.length === 0 ? <p className="text-xs text-muted-foreground">No supported operation matches this search. Unsupported and removed endpoints are never listed here.</p> : null}
        </div>

        {selectedRoute ? <div className="rounded-lg border bg-muted/40 p-3 text-xs">
          <p className="font-mono text-sm font-semibold">{selectedRoute.method} {ECOMMERCE_PLAYGROUND_BASE_PATH}/{selectedRoute.path}</p>
          <p className="mt-1 text-muted-foreground">{selectedRoute.description}</p>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <Badge variant="outline">{authLabel(selectedRoute.auth)}</Badge>
            {selectedRoute.scopes.length
              ? selectedRoute.scopes.map((scope) => <Badge key={scope} variant="secondary">scope: {scope}</Badge>)
              : <Badge variant="secondary">no scope required</Badge>}
            <Badge variant={selectedRoute.stateChanging ? 'destructive' : 'outline'}>{selectedRoute.stateChanging ? 'state-changing' : 'read-only'}</Badge>
            {selectedRoute.customerOwnsResource ? <Badge variant="outline">customer must own the resource</Badge> : null}
            {selectedRoute.requiresIdempotencyKey ? <Badge variant="outline">Idempotency-Key</Badge> : null}
            {selectedRoute.originChecked ? <Badge variant="outline">Origin checked</Badge> : null}
            {selectedRoute.rateLimit ? <Badge variant="outline">rate limited: {selectedRoute.rateLimit}</Badge> : null}
            {selectedRoute.unavailableWithTestCredential ? <Badge variant="destructive">unavailable with a test credential</Badge> : null}
          </div>
          <p className="mt-2 text-muted-foreground">{selectedRoute.responseDescription}</p>
        </div> : null}

        <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
          <div className="space-y-1">
            <Label htmlFor="playground-method">Method</Label>
            <select id="playground-method" className="h-10 w-full rounded-md border bg-background px-3 text-sm" value={method} onChange={(event) => setMethod(event.target.value)}>
              {['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((value) => <option key={value}>{value}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="playground-path">Path (relative to {ECOMMERCE_PLAYGROUND_BASE_PATH})</Label>
            <Input id="playground-path" value={path} onChange={(event) => setPath(event.target.value)} spellCheck={false} className="font-mono text-xs" />
            <p className="text-xs text-muted-foreground">Only operations in the supported contract can be called. Absolute URLs and undeclared routes are rejected server-side.</p>
          </div>
        </div>

        {pathParams(selectedRoute).length ? <div className="space-y-1">
          <p className="text-xs font-medium">Path parameters</p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {pathParams(selectedRoute).map((parameter) => <li key={parameter.name}><code className="text-foreground">{`{${parameter.name}}`}</code>{parameter.description ? ` — ${parameter.description}` : ''}</li>)}
          </ul>
        </div> : null}

        {queryParams(selectedRoute).length ? <div className="space-y-1">
          <p className="text-xs font-medium">Query parameters</p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {queryParams(selectedRoute).map((parameter) => <li key={parameter.name}><code className="text-foreground">{parameter.name}</code>{parameter.required ? ' (required)' : ''}{parameter.description ? ` — ${parameter.description}` : ''}{parameter.example ? ` · e.g. ${parameter.example}` : ''}</li>)}
          </ul>
          {requiredQueryParams.length ? <p className="text-xs text-amber-600">Add required query parameters to the path above, e.g. <code>?{requiredQueryParams[0].name}={requiredQueryParams[0].example ?? '…'}</code>.</p> : null}
        </div> : null}

        {requiredHeaders(selectedRoute).length ? <div className="space-y-1">
          <p className="text-xs font-medium">Headers</p>
          <ul className="space-y-0.5 text-xs text-muted-foreground">
            {selectedRoute && selectedRoute.auth !== 'none' && selectedRoute.auth !== 'provider' ? <li><code className="text-foreground">Authorization: Bearer …</code> — set from the API key field below.</li> : null}
            {requiredHeaders(selectedRoute).map((parameter) => <li key={parameter.name}><code className="text-foreground">{parameter.name}</code>{parameter.required ? ' (required)' : ''}{parameter.description ? ` — ${parameter.description}` : ''}</li>)}
          </ul>
        </div> : null}

        {selectedRoute?.fields.length ? <div className="space-y-1">
          <p className="text-xs font-medium">Request body fields</p>
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-left text-xs">
              <thead className="border-b bg-muted/50 text-muted-foreground"><tr><th className="px-2 py-1">Field</th><th className="px-2 py-1">Type</th><th className="px-2 py-1">Required</th><th className="px-2 py-1">Description</th></tr></thead>
              <tbody>{selectedRoute.fields.map((field) => <tr key={field.name} className="border-b last:border-0 align-top">
                <td className="px-2 py-1 font-mono">{field.name}</td>
                <td className="px-2 py-1 font-mono text-muted-foreground">{field.type}</td>
                <td className="px-2 py-1">{field.required ? 'yes' : 'no'}</td>
                <td className="px-2 py-1 text-muted-foreground">{field.description}{field.example !== undefined && field.example !== '' ? ` · e.g. ${JSON.stringify(field.example)}` : ''}</td>
              </tr>)}</tbody>
            </table>
          </div>
        </div> : null}

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <Label htmlFor="playground-body">JSON body</Label>
            {selectedRoute?.body ? <Button type="button" size="sm" variant="ghost" onClick={() => { setBody(selectedRoute.body); setBodyError(null); }}>Reset to schema template</Button> : null}
          </div>
          <Textarea id="playground-body" value={body} onChange={(event) => { setBody(event.target.value); setBodyError(null); }} rows={10} spellCheck={false} className="font-mono text-xs" placeholder="{}" />
          {bodyError ? <p className="text-xs text-destructive">{bodyError}</p> : null}
          {activePlaceholders.length ? <p className="flex items-start gap-1 text-xs text-amber-600"><AlertTriangle className="mt-0.5 size-3 shrink-0" /><span>Replace these placeholders before sending: {activePlaceholders.map((token) => <code key={token} className="mx-0.5">{token}</code>)}. They begin with <code>{PLAYGROUND_PLACEHOLDER_PREFIX}</code> and are not real values.</span></p> : null}
        </div>

        {selectedRoute?.requiresIdempotencyKey ? <div className="space-y-1">
          <Label htmlFor="playground-idempotency">Idempotency-Key (required by this operation)</Label>
          <Input id="playground-idempotency" value={idempotencyKey} onChange={(event) => setIdempotencyKey(event.target.value)} placeholder="Generated for each new request if left blank" />
          <p className="text-xs text-muted-foreground">Reusing a key returns the original result instead of repeating the operation. The same key with a different body is rejected.</p>
        </div> : null}

        <div className="space-y-1">
          <Label htmlFor="playground-api-key">Site API key {selectedRoute?.auth === 'none' ? '(not used by this operation)' : '(optional)'}</Label>
          <div className="flex gap-2">
            <Input id="playground-api-key" type={showApiKey ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={apiKey} onChange={(event) => setApiKey(event.target.value)} placeholder="Blank = short-lived site test credential" className="font-mono text-xs" />
            <Button type="button" variant="outline" onClick={() => setShowApiKey((value) => !value)}>{showApiKey ? 'Mask' : 'Show'}</Button>
          </div>
          <p className="text-xs text-muted-foreground">Held only in this page’s memory. Never saved, logged, copied into the cURL template, or returned by the proxy.</p>
          <p className="text-xs text-muted-foreground">
            {usesTemporaryTestKey
              ? <>You are about to use a <strong className="text-foreground">temporary test credential</strong>: created for this single request, valid for five minutes, deleted as soon as it finishes, with read/write/customer scopes bound to this site. It is <strong className="text-foreground">not</strong> an isolated database or inventory sandbox.</>
              : <>You are using a <strong className="text-foreground">pasted {apiKey.trim().startsWith('ec_test_') ? 'test' : 'live'} API key</strong>. The request runs with that key’s real scopes and site binding, and its effects are real.</>}
          </p>
        </div>

        <div className="space-y-1">
          <Label htmlFor="playground-customer-token">Customer session token {selectedRoute?.auth === 'apiKeyCustomer' ? '(required by this operation)' : '(optional)'}</Label>
          <div className="flex gap-2">
            <Input id="playground-customer-token" type={showCustomerToken ? 'text' : 'password'} autoComplete="off" spellCheck={false} value={customerToken} onChange={(event) => { setCustomerToken(event.target.value); setCustomerSessionActive(Boolean(event.target.value)); }} placeholder="Register/login can populate this field" className="font-mono text-xs" />
            <Button type="button" variant="outline" onClick={() => setShowCustomerToken((value) => !value)}>{showCustomerToken ? 'Mask' : 'Show'}</Button>
          </div>
          <p className="text-xs text-muted-foreground">{customerSessionActive ? 'Customer session active in page memory. Ownership is always verified server-side against this session.' : 'No customer session supplied.'}</p>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor="playground-public-tracking-key">Public tracking key {selectedRoute?.auth === 'publicTracking' ? '(required by this operation)' : '(optional)'}</Label>
            <Input id="playground-public-tracking-key" type="password" autoComplete="off" value={publicTrackingKey} onChange={(event) => setPublicTrackingKey(event.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="playground-feed-token">Feed token {selectedRoute?.auth === 'feedToken' ? '(required by this operation)' : '(optional)'}</Label>
            <Input id="playground-feed-token" type="password" autoComplete="off" value={feedToken} onChange={(event) => setFeedToken(event.target.value)} />
          </div>
        </div>

        <div className="space-y-1">
          <Label htmlFor="playground-storefront-origin">Storefront Origin {selectedRoute?.originChecked ? '(required by this operation)' : '(for public browser routes)'}</Label>
          <Input id="playground-storefront-origin" type="url" value={storefrontOrigin} onChange={(event) => setStorefrontOrigin(event.target.value)} placeholder="https://shop.example.com" />
          <p className="text-xs text-muted-foreground">Must match the site’s configured storefront URL exactly, including https.</p>
        </div>

        <div className="space-y-1">
          <Label htmlFor="playground-extra-headers">Additional request headers (JSON)</Label>
          <Textarea id="playground-extra-headers" value={requestHeaders} onChange={(event) => setRequestHeaders(event.target.value)} rows={2} spellCheck={false} className="font-mono text-xs" />
          <p className="text-xs text-muted-foreground">Allowed: If-Match, If-None-Match, Accept-Language and X-Requested-With. Credential headers have dedicated masked fields and cannot be set here.</p>
        </div>

        {confirmationRequired ? <div className="flex items-start gap-2 rounded-lg border border-amber-500/50 bg-amber-500/5 p-3 text-xs">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600" />
          <span><strong>This request can change live data.</strong> You will be asked to confirm before it is sent. Orders created here reserve real stock in the order-creation store; customer accounts, addresses, wishlists and reviews are real and permanent. Nothing is rolled back when the request finishes.</span>
        </div> : null}

        {selectedRoute?.unavailableWithTestCredential ? <div className="flex items-start gap-2 rounded-lg border border-destructive/50 bg-destructive/5 p-3 text-xs">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
          <span><strong>{selectedRoute.id} cannot be run with a temporary test credential.</strong> Paste a live API key for this site to run it — the request will then act on live data with that key’s real permissions.</span>
        </div> : null}

        <div className="flex flex-wrap gap-2">
          <Button onClick={run} disabled={pending}><Play className="mr-2 size-4" />{pending ? 'Calling API…' : 'Send request'}</Button>
          <Button type="button" variant="outline" onClick={() => { setResult(''); setCurlCommand(''); setIdempotencyKey(''); setApiKey(''); setCustomerToken(''); setPublicTrackingKey(''); setFeedToken(''); setCustomerSessionActive(false); setBodyError(null); }}>
            <RefreshCw className="mr-2 size-4" />Clear result and credentials
          </Button>
        </div>

        {curlCommand ? <div className="space-y-1">
          <Label>cURL template (secrets redacted)</Label>
          <div className="flex gap-2">
            <Textarea readOnly value={curlCommand} rows={4} className="font-mono text-xs" />
            <Button type="button" variant="outline" onClick={() => { void navigator.clipboard.writeText(curlCommand); toast.success('Copied. Replace the placeholders locally — no credentials were copied.'); }}><Copy className="mr-1 size-4" />Copy</Button>
          </div>
          <p className="text-xs text-muted-foreground">Every secret appears as a placeholder and personal fields in the body are redacted, so this cannot be run as-is and cannot leak a credential.</p>
        </div> : null}
      </div>
    </SectionCard>

    <SectionCard title="Response" description="Secret and credential-shaped fields are redacted from the response body. Only safe response headers are shown.">
      <pre className="max-h-[70vh] min-h-56 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted p-3 font-mono text-xs" aria-live="polite">{result || 'Run a request to see the status, the safe response headers and the formatted body.'}</pre>
      {selectedRoute?.errors.length ? <div className="mt-3 text-xs">
        <p className="font-medium">Expected error responses</p>
        <ul className="mt-1 space-y-0.5 text-muted-foreground">{selectedRoute.errors.map((error) => <li key={`${error.status}-${error.code}`}><code className="text-foreground">{error.status} {error.code}</code> — {error.when}</li>)}</ul>
      </div> : null}
    </SectionCard>
  </div>;
}
