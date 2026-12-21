'use client';

import Link from 'next/link';
import { Eye, EyeOff, ShieldAlert } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { formatDateTime } from '@/lib/dates';

type Detail = {
  id: string;
  provider: string;
  endpoint: string;
  httpMethod: string;
  contentType: string | null;
  userAgent: string | null;
  idempotencyKey: string | null;
  remoteIp: string | null;
  contentLength: number | null;
  authentication: string;
  authorizationProvided: boolean;
  signatureProvided: boolean;
  bodyBytes: number | null;
  bodyTruncated: boolean;
  rawBodyHash: string | null;
  jsonParsed: boolean;
  parseError: string | null;
  providerEventId: string | null;
  eventType: string | null;
  consignmentId: string | null;
  invoice: string | null;
  outcome: string;
  httpStatus: number;
  message: string | null;
  errorCode: string | null;
  changeSummary: unknown;
  durationMs: number | null;
  receivedAt: string;
  processingStartedAt: string | null;
  processingFinishedAt: string | null;
  order: { id: string; code: string } | null;
  courierEvent: {
    id: string;
    providerEventId: string;
    eventType: string;
    rawStatus: string | null;
    normalizedStatus: string | null;
    processed: boolean;
    processingResult: string | null;
    providerOccurredAt: string | null;
  } | null;
};

type Raw = {
  rawBody: string | null;
  rawBodyHash: string | null;
  bodyBytes: number | null;
  bodyTruncated: boolean;
  headers: unknown;
  eventPayload: unknown;
  eventBodyHash: string | null;
};

type ChangeSummary = {
  orderCode?: string | null;
  courierStatus?: { from: string; to: string | null } | null;
  rawStatus?: string | null;
  normalizedStatus?: string | null;
  trackingMessage?: string | null;
  deliveryCharge?: { from: string | null; to: string | null; recorded: boolean } | null;
  courierSyncStatus?: string | null;
  attentionNeeded?: boolean;
  matching?: { matchedBy: string; consignmentId: string } | null;
  note?: string | null;
};

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5 sm:grid-cols-[11rem_1fr] sm:gap-2">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words text-xs">{children}</dd>
    </div>
  );
}

function asSummary(value: unknown): ChangeSummary | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as ChangeSummary : null;
}

/**
 * Everything an operator needs to understand one attempt: what arrived, how it
 * authenticated, what matched, and exactly what changed. Raw material is an
 * explicit, permission-checked action.
 */
export function CourierWebhookRequestDetails({
  detail,
  raw,
  canRevealRaw,
  revealing,
  onReveal,
  onHideRaw,
}: {
  detail: Detail;
  raw: Raw | null;
  canRevealRaw: boolean;
  revealing: boolean;
  onReveal: () => void | Promise<void>;
  onHideRaw: () => void;
}) {
  const summary = asSummary(detail.changeSummary);
  const changed = summary
    ? Object.entries(summary).filter(([, value]) => value !== null && value !== undefined && value !== false)
    : [];

  return (
    <div className="space-y-3 border-t pt-3">
      <dl className="space-y-1">
        <Row label="Request">{detail.httpMethod} {detail.endpoint}</Row>
        <Row label="Received">{formatDateTime(new Date(detail.receivedAt))}</Row>
        <Row label="Authentication">
          <Badge variant={detail.authentication === 'VERIFIED' ? 'success' : detail.authentication === 'NOT_CHECKED' ? 'muted' : 'destructive'}>
            {detail.authentication.replaceAll('_', ' ').toLowerCase()}
          </Badge>
          <span className="ml-2 text-muted-foreground">
            Authorization {detail.authorizationProvided ? 'present' : 'missing'} · signature {detail.signatureProvided ? 'present' : 'missing'}
          </span>
        </Row>
        <Row label="Result">
          <span className="font-medium">{detail.outcome.toLowerCase()}</span>
          <span className="text-muted-foreground"> · HTTP {detail.httpStatus}</span>
          {detail.errorCode ? <span className="text-muted-foreground"> · {detail.errorCode}</span> : null}
          {detail.durationMs !== null ? <span className="text-muted-foreground"> · {detail.durationMs} ms</span> : null}
        </Row>
        {detail.message ? <Row label="Explanation">{detail.message}</Row> : null}
        {detail.parseError ? <Row label="Parse problem">{detail.parseError}</Row> : null}
        <Row label="Body">
          {detail.bodyTruncated
            ? 'Not stored — the request exceeded the 256 KB limit.'
            : detail.bodyBytes === null
              ? 'Empty body.'
              : `${detail.bodyBytes} bytes · JSON ${detail.jsonParsed ? 'parsed' : 'not parsed'}`}
        </Row>
        {detail.rawBodyHash ? <Row label="Body SHA-256"><span className="break-all font-mono">{detail.rawBodyHash}</span></Row> : null}
        {detail.contentType ? <Row label="Content type">{detail.contentType}</Row> : null}
        {detail.userAgent ? <Row label="User agent">{detail.userAgent}</Row> : null}
        {detail.idempotencyKey ? <Row label="Idempotency-Key"><span className="font-mono">{detail.idempotencyKey}</span></Row> : null}
        {detail.remoteIp ? <Row label="Remote IP">{detail.remoteIp}</Row> : null}
        {detail.providerEventId ? <Row label="Provider event ID"><span className="break-all font-mono">{detail.providerEventId}</span></Row> : null}
        {detail.consignmentId || detail.invoice ? (
          <Row label="Provider identifiers">
            {[detail.consignmentId ? `consignment ${detail.consignmentId}` : null, detail.invoice ? `invoice ${detail.invoice}` : null].filter(Boolean).join(' · ')}
          </Row>
        ) : null}
        <Row label="Matched order">
          {detail.order ? (
            <Link href={`/orders/${detail.order.id}`} className="font-mono underline underline-offset-2">{detail.order.code}</Link>
          ) : 'No order was matched.'}
        </Row>
        {detail.courierEvent ? (
          <Row label="Logical event">
            <span className="font-mono">{detail.courierEvent.eventType}</span>
            {' · '}
            {detail.courierEvent.processed ? 'processed' : 'retained for review'}
            {detail.courierEvent.rawStatus ? <span className="text-muted-foreground"> · provider status {detail.courierEvent.rawStatus}</span> : null}
            {detail.courierEvent.normalizedStatus ? <span className="text-muted-foreground"> → {detail.courierEvent.normalizedStatus}</span> : null}
          </Row>
        ) : null}
      </dl>

      <div className="space-y-1 rounded-md border bg-muted/30 p-2">
        <p className="text-xs font-semibold">What changed</p>
        {changed.length === 0 ? (
          <p className="text-xs text-muted-foreground">Nothing changed — no courier status, tracking, charge or order field was modified by this attempt.</p>
        ) : (
          <ul className="space-y-0.5 text-xs">
            {summary?.courierStatus ? (
              <li>Courier status: <span className="font-mono">{summary.courierStatus.from}</span> → <span className="font-mono">{summary.courierStatus.to ?? 'unchanged'}</span></li>
            ) : null}
            {summary?.rawStatus ? <li>Provider status: <span className="font-mono">{summary.rawStatus}</span>{summary.normalizedStatus ? ` → ${summary.normalizedStatus}` : ''}</li> : null}
            {summary?.trackingMessage ? <li>Tracking message: {summary.trackingMessage}</li> : null}
            {summary?.deliveryCharge ? (
              <li>
                Courier delivery charge: {summary.deliveryCharge.from ? `${summary.deliveryCharge.from} → ` : ''}
                {summary.deliveryCharge.to ?? 'not reported'}
                {summary.deliveryCharge.recorded ? ' (recorded on the order charges)' : ' (not recorded)'}
              </li>
            ) : null}
            {summary?.courierSyncStatus ? <li>Courier sync flag: {summary.courierSyncStatus}</li> : null}
            {summary?.attentionNeeded ? <li>Delivery attention flag raised.</li> : null}
            {summary?.matching?.consignmentId ? <li>Matched by consignment ID <span className="font-mono">{summary.matching.consignmentId}</span>.</li> : null}
            {summary?.note ? <li>{summary.note}</li> : null}
          </ul>
        )}
      </div>

      <div className="space-y-2">
        {canRevealRaw ? (
          raw ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-semibold">Raw request</p>
                <Button type="button" size="sm" variant="ghost" onClick={onHideRaw}>
                  <EyeOff className="size-3.5" /> Hide raw data
                </Button>
              </div>
              <div className="space-y-2 rounded-md border bg-muted/30 p-2">
                <p className="text-xs font-medium">Exact request body</p>
                {raw.rawBody === null ? (
                  <p className="text-xs text-muted-foreground">
                    {raw.bodyTruncated ? 'The body was refused for exceeding the size limit and was not stored.' : 'No body was stored for this attempt.'}
                  </p>
                ) : (
                  <pre className="max-h-72 overflow-auto whitespace-pre-wrap break-all rounded bg-background p-2 text-[11px] leading-relaxed">{raw.rawBody}</pre>
                )}
                <p className="text-xs font-medium">Transport headers (credentials redacted)</p>
                <pre className="max-h-48 overflow-auto rounded bg-background p-2 text-[11px] leading-relaxed">{JSON.stringify(raw.headers ?? {}, null, 2)}</pre>
                {raw.eventPayload ? (
                  <>
                    <p className="text-xs font-medium">Stored provider payload</p>
                    <pre className="max-h-72 overflow-auto rounded bg-background p-2 text-[11px] leading-relaxed">{JSON.stringify(raw.eventPayload, null, 2)}</pre>
                  </>
                ) : null}
              </div>
            </div>
          ) : (
            <Button type="button" size="sm" variant="outline" onClick={() => void onReveal()} loading={revealing}>
              <Eye className="size-3.5" /> Reveal raw request data
            </Button>
          )
        ) : (
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <ShieldAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Raw request bodies and headers need the dedicated raw courier webhook permission.
          </p>
        )}
      </div>
    </div>
  );
}
