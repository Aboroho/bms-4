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
import { issueEcommercePublicTrackingTokenAction, previewEcommerceTrackingMappingAction, retryEcommerceTrackingAction, retryEcommerceTrackingEventAction, testEcommerceTrackingProviderAction, updateEcommerceTrackingSettingsAction } from '@/features/ecommerce/server/actions';
import type { TrackingLog, EcommerceTrackingSettingsView, EcommerceTrackingEventLog } from '@/features/ecommerce/ui/components/admin-shared';
import { actionError, SectionCard } from '@/features/ecommerce/ui/components/admin-shared';
import { can } from '@/lib/auth/authorize';

/** Tracking event log, retry controls and tracking settings admin. */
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
