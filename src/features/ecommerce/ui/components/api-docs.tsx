'use client';

import Link from 'next/link';
import { ECOMMERCE_OPENAPI } from '@/features/ecommerce/domain/openapi';
import { SectionCard } from '@/features/ecommerce/ui/components/admin-shared';
import { can } from '@/lib/auth/authorize';

/** Rendered OpenAPI reference for the public Ecommerce API. */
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
      <SectionCard title="Order request example" description="The server derives prices, the connected store&rsquo;s delivery charge, aggregate availability and the order store itself.">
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
      <SectionCard title="Limits and assumptions"><ul className="list-disc space-y-2 pl-5 text-sm text-muted-foreground"><li>Currency conversion and payment-provider capture/refund are not implemented.</li><li>Delivery charges come from the store connected as the site&rsquo;s order store: its default charge plus its district groups. The browser never sends a delivery amount, and courier rates are not inferred.</li><li>Browser CORS requires the exact origin in <code>API_CORS_ORIGINS</code>; CORS is not authentication.</li><li>Product feed tokens and cart/customer tokens are secrets. Do not put the site API key in a public storefront bundle.</li></ul></SectionCard>
    </div>
  </div>;
}
