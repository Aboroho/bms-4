'use client';

import * as React from 'react';
import Link from 'next/link';
import { ArrowLeft, BookOpen, ExternalLink } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  ECOMMERCE_API_OPERATIONS,
  ECOMMERCE_COMMON_ERRORS,
  ecommerceOperationGroups,
  type EcommerceOperation,
} from '@/features/ecommerce/domain/api-routes';
import {
  API_BEHAVIOR,
  AUTHENTICATION,
  ERROR_REFERENCE,
  ECOMMERCE_USER_DOC_SECTIONS,
  GETTING_STARTED,
} from '@/features/ecommerce/domain/docs/api-user-docs';
import { INTEGRATION_GUIDES } from '@/features/ecommerce/domain/docs/integration-guides';
import { requestBodyExample } from '@/features/ecommerce/domain/openapi';

/**
 * Ecommerce API **user** documentation.
 *
 * Audience: an external storefront or integration developer. Everything on this
 * page is written for someone who has never seen the BMS source code, and the
 * endpoint reference is generated from the canonical route contract so it can
 * never document something the API does not serve.
 */

const AUTH_LABEL: Record<EcommerceOperation['auth'], string> = {
  none: 'No authentication',
  apiKey: 'API key',
  apiKeyCustomer: 'API key + customer session',
  publicTracking: 'API key or public tracking key',
  feedToken: 'Feed token',
  provider: 'Provider callback (not called by you)',
};

const SITE_LABEL: Record<EcommerceOperation['siteResolution'], string> = {
  credential: 'from the API key',
  feedToken: 'from the feed token',
  publicTrackingKey: 'from the tracking key',
  paymentState: 'from the stored payment for this callback',
  none: 'not applicable',
};

function Code({ children }: { children: string }) {
  return <pre className="overflow-x-auto rounded-lg bg-muted p-3 text-xs leading-relaxed">{children}</pre>;
}

function Bullets({ items }: { items: string[] }) {
  return <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted-foreground">{items.map((item) => <li key={item}>{item}</li>)}</ul>;
}

function Note({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border bg-muted/40 p-3 text-sm leading-relaxed text-muted-foreground">{children}</p>;
}

/** Renders one endpoint's full reference entry, from the contract. */
function EndpointEntry({ operation, host }: { operation: EcommerceOperation; host: string }) {
  const bodyExample = requestBodyExample(operation);
  const query = operation.query ?? [];
  const pathParams = [...operation.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  return <article id={operation.id.replace(/[^A-Za-z0-9]+/g, '-')} className="scroll-mt-24 rounded-xl border p-4">
    <header className="flex flex-wrap items-center gap-2">
      <Badge variant={operation.method === 'GET' ? 'secondary' : 'default'} className="font-mono">{operation.method}</Badge>
      <code className="break-all text-sm font-semibold">{operation.path}</code>
      {operation.deprecated ? <Badge variant="outline">Deprecated</Badge> : null}
      {operation.visibility === 'provider' ? <Badge variant="outline">Provider callback</Badge> : null}
    </header>
    <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{operation.description}</p>

    <dl className="mt-3 grid gap-x-4 gap-y-2 text-xs sm:grid-cols-[170px_minmax(0,1fr)]">
      <dt className="font-medium text-foreground">Authentication</dt>
      <dd className="text-muted-foreground">{AUTH_LABEL[operation.auth]}</dd>
      <dt className="font-medium text-foreground">Required scopes</dt>
      <dd className="text-muted-foreground">{operation.scopes.length ? operation.scopes.join(' + ') : 'None'}</dd>
      <dt className="font-medium text-foreground">Site resolved</dt>
      <dd className="text-muted-foreground">{SITE_LABEL[operation.siteResolution]}</dd>
      <dt className="font-medium text-foreground">Ownership</dt>
      <dd className="text-muted-foreground">{operation.customerOwnsResource ? 'The caller must own this resource; anything else answers 404.' : 'Not applicable.'}</dd>
      <dt className="font-medium text-foreground">Effect</dt>
      <dd className="text-muted-foreground">{operation.stateChanging ? 'Changes state.' : 'Read-only.'}{operation.idempotencyKey ? ' Requires an Idempotency-Key header.' : ''}{operation.originChecked ? ' Validates the storefront Origin header.' : ''}{operation.rateLimit ? ` Rate limited (${operation.rateLimit}).` : ''}</dd>
    </dl>

    {pathParams.length ? <div className="mt-4">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Path parameters</h4>
      <ul className="mt-1 space-y-1 text-sm text-muted-foreground">{pathParams.map((name) => <li key={name}><code className="text-foreground">{`{${name}}`}</code> — {PATH_HELP[name] ?? 'The identifier of the resource.'}</li>)}</ul>
    </div> : null}

    {query.length ? <div className="mt-4 overflow-x-auto">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Query parameters</h4>
      <table className="mt-1 w-full text-left text-xs">
        <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Name</th><th className="py-1 pr-3">Required</th><th className="py-1 pr-3">Description</th><th className="py-1">Example</th></tr></thead>
        <tbody>{query.map((parameter) => <tr key={parameter.name} className="border-b last:border-0">
          <td className="py-1 pr-3 font-mono">{parameter.name}</td>
          <td className="py-1 pr-3">{parameter.required ? 'yes' : 'no'}</td>
          <td className="py-1 pr-3 text-muted-foreground">{parameter.description}</td>
          <td className="py-1 font-mono text-muted-foreground">{parameter.example ?? '—'}</td>
        </tr>)}</tbody>
      </table>
    </div> : null}

    {operation.idempotencyKey || operation.originChecked ? <div className="mt-4">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Required headers</h4>
      <ul className="mt-1 space-y-1 text-sm text-muted-foreground">
        {operation.idempotencyKey ? <li><code className="text-foreground">Idempotency-Key</code> — your own unique key for this attempt, 8–120 characters.</li> : null}
        {operation.originChecked ? <li><code className="text-foreground">Origin</code> — your storefront origin, validated against the site configuration when the browser tracking key is used.</li> : null}
      </ul>
    </div> : null}

    {operation.body ? <div className="mt-4">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Request body</h4>
      <p className="mt-1 text-sm text-muted-foreground">{operation.body.description}</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Field</th><th className="py-1 pr-3">Type</th><th className="py-1 pr-3">Required</th><th className="py-1">Description</th></tr></thead>
          <tbody>{operation.body.fields.map((field) => <tr key={field.name} className="border-b align-top last:border-0">
            <td className="py-1 pr-3 font-mono">{field.name}</td>
            <td className="py-1 pr-3">{field.type}</td>
            <td className="py-1 pr-3">{field.required ? 'yes' : 'no'}</td>
            <td className="py-1 text-muted-foreground">{field.description}{field.constraints ? <span className="block font-mono text-[11px]">{JSON.stringify(field.constraints)}</span> : null}</td>
          </tr>)}</tbody>
        </table>
      </div>
      <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Example request body</p>
      <div className="mt-1"><Code>{JSON.stringify(bodyExample, null, 2)}</Code></div>
    </div> : null}

    <div className="mt-4 grid gap-3 lg:grid-cols-2">
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Request example</h4>
        <div className="mt-1"><Code>{curlFor(operation, host)}</Code></div>
      </div>
      <div>
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Success response · HTTP {operation.response.successStatus}</h4>
        <div className="mt-1"><Code>{operation.path === '/feeds/meta' ? String((operation.response.example as { body?: string }).body ?? '') : JSON.stringify(operation.response.example, null, 2)}</Code></div>
      </div>
    </div>
    <p className="mt-2 text-xs text-muted-foreground">{operation.response.description}</p>

    {operation.errors.length ? <div className="mt-4">
      <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Error responses</h4>
      <ul className="mt-1 space-y-1 text-sm text-muted-foreground">{operation.errors.map((error) => <li key={`${error.status}-${error.code}`}><code className="text-foreground">{error.status} {error.code}</code> — {error.when}</li>)}</ul>
    </div> : null}
  </article>;
}

const PATH_HELP: Record<string, string> = {
  productId: 'A published product id, or its slug.',
  cartId: 'The cart id returned by POST /carts.',
  orderId: 'The order id. Must belong to the authenticated customer.',
  orderCode: 'The order code shown to the shopper.',
  addressId: 'The saved address id. Must belong to the authenticated customer.',
  slug: 'The page slug, lowercase letters, digits and hyphens.',
};

/** Realistic sample values for each documented path parameter. */
const PATH_EXAMPLES: Record<string, string> = {
  productId: 'leather-tote',
  cartId: 'cart_example_id',
  orderId: 'order_example_id',
  orderCode: 'ORD-001042',
  addressId: 'address_example_id',
  slug: 'about-us',
};

const PLACEHOLDER_HOST = 'https://your-bms-host.example';

/**
 * A realistic cURL example, built from the same contract declaration as
 * everything else on this page. Every secret is shown as an explicit
 * `REPLACE_WITH_…` placeholder, and the host is whatever the reader typed
 * above, so nothing here can be copied into a shell and run against a real
 * system unchanged.
 */
function curlFor(operation: EcommerceOperation, host: string): string {
  const path = operation.path.replace(/\{(\w+)\}/g, (_match, name: string) => PATH_EXAMPLES[name] ?? `REPLACE_WITH_${name.toUpperCase()}`);
  const base = `${host.replace(/\/$/, '')}${GETTING_STARTED.baseUrl}${path}`;
  const query = (operation.query ?? [])
    .filter((parameter) => parameter.required)
    .map((parameter) => `${parameter.name}=${encodeURIComponent(parameter.example ?? '')}`)
    .join('&');
  const url = query ? `${base}?${query}` : base;

  const parts: string[] = [`curl -s -X ${operation.method} '${url}'`];
  if (operation.auth === 'apiKey' || operation.auth === 'apiKeyCustomer' || operation.auth === 'publicTracking') {
    parts.push(`-H 'Authorization: Bearer ec_live_REPLACE_WITH_YOUR_API_KEY'`);
  }
  if (operation.auth === 'apiKeyCustomer') parts.push(`-H 'X-Ecommerce-Customer-Token: REPLACE_WITH_CUSTOMER_TOKEN'`);
  if (operation.auth === 'publicTracking') parts.push(`-H 'X-Ecommerce-Public-Tracking-Key: ec_track_REPLACE_WITH_PUBLIC_TRACKING_KEY'`);
  if (operation.auth === 'feedToken') parts.push(`-H 'X-Ecommerce-Feed-Token: ec_feed_REPLACE_WITH_FEED_TOKEN'`);
  if (operation.originChecked) parts.push(`-H 'Origin: https://shop.example.com'`);
  if (operation.idempotencyKey) parts.push(`-H 'Idempotency-Key: web-cart-2026-00001'`);
  const body = requestBodyExample(operation);
  if (body !== undefined) parts.push(`-H 'Content-Type: application/json'`);
  if (body !== undefined) parts.push(`--data '${JSON.stringify(body)}'`);

  return parts.join(' \\\n  ');
}

export function EcommerceApiUserDocs({ backHref, openApiUrl }: { backHref: string; openApiUrl: string }) {
  const [host, setHost] = React.useState('https://your-bms-host.example');
  const [search, setSearch] = React.useState('');
  const groups = ecommerceOperationGroups();
  const operations = ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility !== 'internal');
  const filtered = search.trim()
    ? operations.filter((operation) => `${operation.method} ${operation.path} ${operation.summary} ${operation.description}`.toLowerCase().includes(search.toLowerCase()))
    : operations;

  return <div className="space-y-6">
    <div className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2"><BookOpen className="size-5 text-muted-foreground" /><h2 className="text-lg font-semibold">Ecommerce API reference</h2><Badge variant="secondary">v1</Badge></div>
          <p className="mt-1 text-sm text-muted-foreground">Everything needed to build a storefront against this API — authentication, conventions, every endpoint, integration guides and error codes.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href={backHref} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 hover:bg-muted"><ArrowLeft className="size-4" />Integrations</Link>
          <a href={openApiUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 rounded-md border px-3 py-2 hover:bg-muted">OpenAPI JSON <ExternalLink className="size-4" /></a>
        </div>
      </div>
      <nav aria-label="Documentation sections" className="mt-3 flex flex-wrap gap-2 text-sm">
        {ECOMMERCE_USER_DOC_SECTIONS.map((section) => <a key={section.id} href={`#${section.id}`} className="rounded-md border px-3 py-1.5 hover:bg-muted">{section.title}</a>)}
      </nav>
    </div>

    <section id="getting-started" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Getting started</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">{GETTING_STARTED.intro}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1"><Label htmlFor="docs-host">Your API host</Label><Input id="docs-host" value={host} onChange={(event) => setHost(event.target.value)} spellCheck={false} /><p className="text-xs text-muted-foreground">Examples below use this host. Nothing is stored or sent.</p></div>
            <div className="space-y-1"><Label>Base URL</Label><p className="rounded-md border bg-muted px-3 py-2 font-mono text-xs">{host.replace(/\/+$/, '')}{GETTING_STARTED.baseUrl}</p><p className="text-xs text-muted-foreground">API version <code>{GETTING_STARTED.version}</code> — {GETTING_STARTED.versionNote}</p></div>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Required and optional headers</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Header</th><th className="py-1 pr-3">When</th><th className="py-1 pr-3">Value</th><th className="py-1">Notes</th></tr></thead>
                <tbody>{GETTING_STARTED.headers.map((header) => <tr key={header.name} className="border-b align-top last:border-0">
                  <td className="py-1 pr-3 font-mono">{header.name}</td>
                  <td className="py-1 pr-3">{header.required}</td>
                  <td className="py-1 pr-3 font-mono text-muted-foreground">{header.value}</td>
                  <td className="py-1 text-muted-foreground">{header.note}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div><h3 className="text-sm font-semibold">Your first request</h3><div className="mt-1"><Code>{GETTING_STARTED.firstRequest.replace('https://your-bms-host.example', host.replace(/\/+$/, ''))}</Code></div></div>
            <div><h3 className="text-sm font-semibold">Response</h3><div className="mt-1"><Code>{GETTING_STARTED.firstResponse}</Code></div></div>
          </div>
          <Note>{GETTING_STARTED.baseUrlNote}</Note>
        </CardContent>
      </Card>
    </section>

    <section id="authentication" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Authentication and authorization</CardTitle></CardHeader>
        <CardContent className="space-y-5 text-sm">
          <div className="grid gap-3 lg:grid-cols-2">
            {AUTHENTICATION.methods.map((method) => <div key={method.id} className="rounded-lg border p-3">
              <h3 className="text-sm font-semibold">{method.title}</h3>
              <p className="mt-0.5 text-xs text-muted-foreground">{method.summary}</p>
              <p className="mt-2 text-sm text-muted-foreground"><strong className="text-foreground">How to send it:</strong> {method.how}</p>
              <div className="mt-2"><Bullets items={method.details} /></div>
            </div>)}
          </div>
          <div>
            <h3 className="text-sm font-semibold">Scopes</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Scope</th><th className="py-1 pr-3">What it allows</th><th className="py-1">Assign it to</th></tr></thead>
                <tbody>{AUTHENTICATION.scopes.map((scope) => <tr key={scope.name} className="border-b align-top last:border-0">
                  <td className="py-1 pr-3 font-mono">{scope.name}</td>
                  <td className="py-1 pr-3 text-muted-foreground">{scope.meaning}</td>
                  <td className="py-1 text-muted-foreground">{scope.assignTo}</td>
                </tr>)}</tbody>
              </table>
            </div>
            <div className="mt-2 space-y-2"><Note>{AUTHENTICATION.scopeNote}</Note><Note>{AUTHENTICATION.publicEndpoints}</Note></div>
          </div>
        </CardContent>
      </Card>
    </section>

    <section id="behavior" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Common API behaviour</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div className="grid gap-3 lg:grid-cols-2">
            <div><h3 className="text-sm font-semibold">Success envelope</h3><div className="mt-1"><Code>{API_BEHAVIOR.successEnvelope}</Code></div></div>
            <div><h3 className="text-sm font-semibold">Error envelope</h3><div className="mt-1"><Code>{API_BEHAVIOR.errorEnvelope}</Code></div></div>
          </div>
          <Note>{API_BEHAVIOR.envelopeNote}</Note>
          <div>
            <h3 className="text-sm font-semibold">HTTP status codes</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Status</th><th className="py-1">Meaning</th></tr></thead>
                <tbody>{API_BEHAVIOR.statusCodes.map((entry) => <tr key={entry.status} className="border-b last:border-0"><td className="py-1 pr-3 font-mono">{entry.status}</td><td className="py-1 text-muted-foreground">{entry.meaning}</td></tr>)}</tbody>
              </table>
            </div>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            <div><h3 className="text-sm font-semibold">Pagination</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.pagination}</p></div>
            <div><h3 className="text-sm font-semibold">Filtering</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.filtering}</p></div>
            <div><h3 className="text-sm font-semibold">Sorting</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.sorting}</p></div>
            <div><h3 className="text-sm font-semibold">Caching and ETags</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.caching}</p></div>
          </div>
          <div><h3 className="text-sm font-semibold">Idempotency</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.idempotency}</p></div>
          <div>
            <h3 className="text-sm font-semibold">Rate limits</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Operation</th><th className="py-1 pr-3">Limit</th><th className="py-1">Counted per</th></tr></thead>
                <tbody>{API_BEHAVIOR.rateLimits.map((entry) => <tr key={entry.operation} className="border-b last:border-0"><td className="py-1 pr-3">{entry.operation}</td><td className="py-1 pr-3">{entry.limit}</td><td className="py-1 text-muted-foreground">{entry.key}</td></tr>)}</tbody>
              </table>
            </div>
            <div className="mt-2"><Note>{API_BEHAVIOR.rateLimitNote}</Note></div>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Data formats</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Item</th><th className="py-1">Rule</th></tr></thead>
                <tbody>{API_BEHAVIOR.formats.map((entry) => <tr key={entry.item} className="border-b align-top last:border-0"><td className="py-1 pr-3 font-medium">{entry.item}</td><td className="py-1 text-muted-foreground">{entry.rule}</td></tr>)}</tbody>
              </table>
            </div>
          </div>
          <div><h3 className="text-sm font-semibold">Validation errors</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.validationErrors}</p></div>
          <div>
            <h3 className="text-sm font-semibold">Retry guidance</h3>
            <ul className="mt-1 space-y-1 text-sm text-muted-foreground">{API_BEHAVIOR.retryGuidance.map((entry) => <li key={entry.situation}><code className="text-foreground">{entry.situation}</code> — {entry.action}</li>)}</ul>
          </div>
          <div><h3 className="text-sm font-semibold">Webhooks and callbacks</h3><p className="mt-1 text-sm leading-relaxed text-muted-foreground">{API_BEHAVIOR.webhooks}</p></div>
        </CardContent>
      </Card>
    </section>

    <section id="endpoints" className="scroll-mt-24 space-y-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Endpoint reference</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="leading-relaxed text-muted-foreground">Every supported endpoint, generated from the same contract the API itself routes on. {operations.length} operations across {groups.length} functional areas.</p>
          <div className="space-y-1"><Label htmlFor="docs-endpoint-search">Filter endpoints</Label><Input id="docs-endpoint-search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search method, path or description" /></div>
          <div className="flex flex-wrap gap-2 text-xs">
            {groups.map((group) => <a key={group} href={`#group-${group.replace(/[^A-Za-z0-9]+/g, '-')}`} className="rounded-md border px-2 py-1 hover:bg-muted">{group}</a>)}
          </div>
        </CardContent>
      </Card>
      {groups.map((group) => {
        const groupOperations = filtered.filter((operation) => operation.group === group);
        if (!groupOperations.length) return null;
        return <div key={group} id={`group-${group.replace(/[^A-Za-z0-9]+/g, '-')}`} className="scroll-mt-24 space-y-3">
          <h3 className="text-base font-semibold">{group}</h3>
          {groupOperations.map((operation) => <EndpointEntry key={operation.id} operation={operation} host={host} />)}
        </div>;
      })}
      {!filtered.length ? <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">No endpoint matches “{search}”.</p> : null}
    </section>

    <section id="guides" className="scroll-mt-24 space-y-4">
      <Card>
        <CardHeader><CardTitle className="text-base">Integration guides</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <p className="leading-relaxed text-muted-foreground">End-to-end examples for the flows a storefront actually implements. Every value shown is realistic; anything you must replace is written as <code>REPLACE_WITH_…</code>.</p>
          <div className="flex flex-wrap gap-2 text-xs">{INTEGRATION_GUIDES.map((guide) => <a key={guide.id} href={`#guide-${guide.id}`} className="rounded-md border px-2 py-1 hover:bg-muted">{guide.title}</a>)}</div>
        </CardContent>
      </Card>
      {INTEGRATION_GUIDES.map((guide) => <Card key={guide.id} id={`guide-${guide.id}`} className="scroll-mt-24">
        <CardHeader><CardTitle className="text-base">{guide.title}</CardTitle><p className="text-sm text-muted-foreground">{guide.summary}</p></CardHeader>
        <CardContent className="space-y-4 text-sm">
          {guide.steps.map((step, index) => <div key={step.title}>
            <h4 className="text-sm font-semibold">{index + 1}. {step.title}</h4>
            <p className="mt-1 leading-relaxed text-muted-foreground">{step.body}</p>
            {step.code ? <div className="mt-2"><Code>{step.code.replaceAll('https://your-bms-host.example', host.replace(/\/+$/, ''))}</Code></div> : null}
          </div>)}
          {guide.notes?.length ? <div><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Notes</h4><div className="mt-1"><Bullets items={guide.notes} /></div></div> : null}
        </CardContent>
      </Card>)}
    </section>

    <section id="errors" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Error reference</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">Every error code this API can return, what causes it, whether you can retry, and what to do about it. Errors never contain internal details, database information or stack traces.</p>
          <div className="space-y-3">
            {ERROR_REFERENCE.map((error) => <div key={error.code} className="rounded-lg border p-3">
              <div className="flex flex-wrap items-center gap-2"><code className="text-sm font-semibold">{error.code}</code><Badge variant="outline">HTTP {error.status}</Badge><Badge variant="secondary">{error.retry === 'No' ? 'Do not retry' : error.retry.startsWith('Yes') ? 'Retry' : 'Retry with care'}</Badge></div>
              <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[130px_minmax(0,1fr)]">
                <dt className="font-medium text-foreground">Cause</dt><dd className="text-muted-foreground">{error.cause}</dd>
                <dt className="font-medium text-foreground">Retry</dt><dd className="text-muted-foreground">{error.retry}</dd>
                <dt className="font-medium text-foreground">Resolution</dt><dd className="text-muted-foreground">{error.resolution}</dd>
              </dl>
            </div>)}
          </div>
          <div>
            <h3 className="text-sm font-semibold">Errors common to every authenticated endpoint</h3>
            <ul className="mt-1 space-y-1 text-sm text-muted-foreground">{ECOMMERCE_COMMON_ERRORS.map((error) => <li key={error.code}><code className="text-foreground">{error.status} {error.code}</code> — {error.when}</li>)}</ul>
          </div>
          <Note>This API intentionally does not expose internal error messages, table or column names, service names, or stack traces. If you need more detail about a failure, your site administrator can find the corresponding entry in the site’s logs.</Note>
        </CardContent>
      </Card>
    </section>
  </div>;
}
