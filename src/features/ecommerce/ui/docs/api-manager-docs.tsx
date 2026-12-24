'use client';

import Link from 'next/link';
import { ArrowLeft, ExternalLink, ShieldAlert, Wrench } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ECOMMERCE_API_OPERATIONS } from '@/features/ecommerce/domain/api-routes';
import {
  ECOMMERCE_MANAGER_DOC_SECTIONS,
  MANAGER_DOCS,
  MANAGER_WARNINGS,
} from '@/features/ecommerce/domain/docs/api-manager-docs';

/**
 * Ecommerce API **manager** documentation.
 *
 * Audience: BMS staff and administrators who run a site, issue credentials and
 * configure integrations. This is deliberately separate from — and written
 * differently from — the API consumer reference.
 */

function Steps({ items }: { items: string[] }) {
  return <ol className="list-decimal space-y-1 pl-5 text-sm leading-relaxed text-muted-foreground">{items.map((item) => <li key={item}>{item}</li>)}</ol>;
}

function Bullets({ items }: { items: string[] }) {
  return <ul className="list-disc space-y-1 pl-5 text-sm leading-relaxed text-muted-foreground">{items.map((item) => <li key={item}>{item}</li>)}</ul>;
}

function Callout({ tone, title, children }: { tone: 'warn' | 'info'; title: string; children: React.ReactNode }) {
  return <div className={`rounded-lg border p-3 ${tone === 'warn' ? 'border-amber-500/50 bg-amber-500/5' : 'bg-muted/40'}`}>
    <p className="flex items-center gap-2 text-sm font-semibold">{tone === 'warn' ? <ShieldAlert className="size-4" /> : null}{title}</p>
    <div className="mt-1 text-sm leading-relaxed text-muted-foreground">{children}</div>
  </div>;
}

export function EcommerceApiManagerDocs({ backHref, userDocsHref, playgroundHref }: { backHref: string; userDocsHref: string; playgroundHref?: string }) {
  const publicOperations = ECOMMERCE_API_OPERATIONS.filter((operation) => operation.visibility === 'public');
  const readOnly = publicOperations.filter((operation) => !operation.stateChanging).length;
  const write = publicOperations.filter((operation) => operation.stateChanging).length;

  return <div className="space-y-6">
    <div className="rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2"><Wrench className="size-5 text-muted-foreground" /><h2 className="text-lg font-semibold">Managing the Ecommerce API</h2></div>
          <p className="mt-1 text-sm text-muted-foreground">For BMS staff and site administrators: credentials, scopes, integration setup and troubleshooting. Building a storefront? Use the API reference instead.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href={backHref} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 hover:bg-muted"><ArrowLeft className="size-4" />Integrations</Link>
          <Link href={userDocsHref} className="inline-flex items-center gap-1 rounded-md border px-3 py-2 hover:bg-muted">API reference <ExternalLink className="size-4" /></Link>
        </div>
      </div>
      <nav aria-label="Manager documentation sections" className="mt-3 flex flex-wrap gap-2 text-sm">
        {ECOMMERCE_MANAGER_DOC_SECTIONS.map((section) => <a key={section.id} href={`#${section.id}`} className="rounded-md border px-3 py-1.5 hover:bg-muted">{section.title}</a>)}
      </nav>
    </div>

    <Callout tone="warn" title="Read this before you create a credential">
      <ul className="list-disc space-y-1 pl-5">{MANAGER_WARNINGS.map((warning) => <li key={warning.title}><strong className="text-foreground">{warning.title}.</strong> {warning.body}</li>)}</ul>
    </Callout>

    <section id="credentials" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">What API credentials are</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.credentials.intro}</p>
          <div className="grid gap-3 lg:grid-cols-2">{MANAGER_DOCS.credentials.points.map((point) => <div key={point.title} className="rounded-lg border p-3"><h3 className="text-sm font-semibold">{point.title}</h3><p className="mt-1 leading-relaxed text-muted-foreground">{point.body}</p></div>)}</div>
          <Callout tone="info" title="What the API actually exposes">
            <p>The API has {publicOperations.length} documented operations: {readOnly} read-only and {write} that change state. Everything is scoped to one site by the credential itself — there is no way for a caller to address another site by changing a request.</p>
          </Callout>
        </CardContent>
      </Card>
    </section>

    <section id="create-revoke" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Creating and revoking credentials</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div><h3 className="text-sm font-semibold">Creating a credential</h3><div className="mt-1"><Steps items={MANAGER_DOCS.createRevoke.create} /></div></div>
          <div><h3 className="text-sm font-semibold">Revoking a credential</h3><div className="mt-1"><Steps items={MANAGER_DOCS.createRevoke.revoke} /></div></div>
          <Callout tone="warn" title="The key is shown once"><p>Copy it at the moment it is displayed and put it directly into the integration’s secret store. BMS cannot show it to you again, and support cannot recover it.</p></Callout>
        </CardContent>
      </Card>
    </section>

    <section id="choose-site" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Choosing the correct site</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.chooseSite.intro}</p>
          <div className="mt-1"><Steps items={MANAGER_DOCS.chooseSite.how} /></div>
          <Callout tone="warn" title="The most common mistake"><p>{MANAGER_DOCS.chooseSite.warning}</p></Callout>
        </CardContent>
      </Card>
    </section>

    <section id="scopes" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">How scopes control access</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.scopes.intro}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Scope</th><th className="py-1 pr-3">What it allows</th><th className="py-1">Give it to</th></tr></thead>
              <tbody>{MANAGER_DOCS.scopes.table.map((row) => <tr key={row.scope} className="border-b align-top last:border-0">
                <td className="py-1 pr-3 font-mono">{row.scope}</td><td className="py-1 pr-3 text-muted-foreground">{row.allows}</td><td className="py-1 text-muted-foreground">{row.give}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <div>
            <h3 className="text-sm font-semibold">Recommended scope sets</h3>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b text-muted-foreground"><tr><th className="py-1 pr-3">Integration</th><th className="py-1 pr-3">Scopes</th><th className="py-1">Why</th></tr></thead>
                <tbody>{MANAGER_DOCS.scopes.recommendations.map((row) => <tr key={row.integration} className="border-b align-top last:border-0">
                  <td className="py-1 pr-3">{row.integration}</td><td className="py-1 pr-3 font-mono">{row.scopes}</td><td className="py-1 text-muted-foreground">{row.why}</td>
                </tr>)}</tbody>
              </table>
            </div>
          </div>
          <Callout tone="warn" title="Never ship a credential to the browser"><p>{MANAGER_DOCS.scopes.warning}</p></Callout>
        </CardContent>
      </Card>
    </section>

    <section id="rotation" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Rotation and security practice</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.rotation.intro}</p>
          <div><h3 className="text-sm font-semibold">Rotating without downtime</h3><div className="mt-1"><Steps items={MANAGER_DOCS.rotation.steps} /></div></div>
          <div><h3 className="text-sm font-semibold">Practice</h3><div className="mt-1"><Bullets items={MANAGER_DOCS.rotation.practices} /></div></div>
        </CardContent>
      </Card>
    </section>

    <section id="tracking-config" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Configuring tracking integrations</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.trackingConfig.intro}</p>
          <div><Steps items={MANAGER_DOCS.trackingConfig.steps} /></div>
          <div><h3 className="text-sm font-semibold">Good to know</h3><div className="mt-1"><Bullets items={MANAGER_DOCS.trackingConfig.notes} /></div></div>
        </CardContent>
      </Card>
    </section>

    <section id="payment-config" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Configuring payment integrations</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.paymentConfig.intro}</p>
          <div><Steps items={MANAGER_DOCS.paymentConfig.steps} /></div>
          <div><h3 className="text-sm font-semibold">Good to know</h3><div className="mt-1"><Bullets items={MANAGER_DOCS.paymentConfig.notes} /></div></div>
        </CardContent>
      </Card>
    </section>

    <section id="playground" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Using the playground safely</CardTitle></CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.playground.intro}</p>
          <div><h3 className="text-sm font-semibold">What it is</h3><div className="mt-1"><Bullets items={MANAGER_DOCS.playground.whatItIs} /></div></div>
          <Callout tone="warn" title="What it is not — please read">
            <ul className="list-disc space-y-1 pl-5">{MANAGER_DOCS.playground.whatItIsNot.map((item) => <li key={item}>{item}</li>)}</ul>
          </Callout>
          <div><h3 className="text-sm font-semibold">Safe use</h3><div className="mt-1"><Bullets items={MANAGER_DOCS.playground.safeUse} /></div></div>
          {playgroundHref ? <Link href={playgroundHref} className="inline-block rounded-md border px-3 py-2 hover:bg-muted">Open the API playground →</Link> : null}
        </CardContent>
      </Card>
    </section>

    <section id="troubleshooting" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Troubleshooting authentication and integration problems</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.troubleshooting.intro}</p>
          {MANAGER_DOCS.troubleshooting.items.map((item) => <div key={item.symptom} className="rounded-lg border p-3">
            <p className="font-medium">{item.symptom}</p>
            <dl className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[110px_minmax(0,1fr)]">
              <dt className="font-medium text-foreground">Likely cause</dt><dd className="text-muted-foreground">{item.causes}</dd>
              <dt className="font-medium text-foreground">What to do</dt><dd className="text-muted-foreground">{item.fix}</dd>
            </dl>
          </div>)}
        </CardContent>
      </Card>
    </section>

    <section id="identify" className="scroll-mt-24">
      <Card>
        <CardHeader><CardTitle className="text-base">Identifying which site and credentials an integration uses</CardTitle></CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p className="leading-relaxed text-muted-foreground">{MANAGER_DOCS.identify.intro}</p>
          <div><Steps items={MANAGER_DOCS.identify.steps} /></div>
          <Callout tone="info" title="Key prefixes are safe to compare"><p>The first characters of a key are stored and displayed, so you can match a key to a site without ever revealing the secret. If a key cannot be matched to any site, revoke it.</p></Callout>
        </CardContent>
      </Card>
    </section>

    <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"><Badge variant="outline">Staff documentation</Badge><span>This page describes operating the API. For calling it, use the API reference.</span></div>
  </div>;
}
