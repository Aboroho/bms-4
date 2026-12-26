import { AlertTriangle } from 'lucide-react';

/**
 * A provider service alert recorded at booking time (Steadfast `service_alert`,
 * persisted in consignment metadata). The booking itself succeeded — the alert
 * describes a courier-side problem (e.g. expected delivery delay or a pending
 * restoration) that staff should see alongside the parcel.
 */
export function serviceAlertFromMetadata(metadata: unknown): unknown {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return null;
  return (metadata as Record<string, unknown>).serviceAlert ?? null;
}

function alertText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export function describeServiceAlert(alert: unknown): { message: string; details: Array<{ label: string; value: string }> } | null {
  if (typeof alert === 'string') {
    return alert.trim() ? { message: alert.trim(), details: [] } : null;
  }
  if (!alert || typeof alert !== 'object' || Array.isArray(alert)) return null;
  const row = alert as Record<string, unknown>;
  const message = alertText(row.message) ?? alertText(row.detail) ?? alertText(row.title) ?? alertText(row.alert);
  const detailDefs: Array<[string[], string]> = [
    [['estimated_delay', 'estimatedDelay', 'delay'], 'Estimated delay'],
    [['expected_restoration', 'expectedRestoration', 'restoration_at', 'restored_at', 'restoration'], 'Expected restoration'],
    [['until', 'valid_until'], 'Valid until'],
  ];
  const details = detailDefs.flatMap(([keys, label]) => {
    const value = keys.map((key) => alertText(row[key])).find((entry): entry is string => Boolean(entry));
    return value ? [{ label, value }] : [];
  });
  if (!message && details.length === 0) return null;
  return {
    message: message ?? 'The courier reported a service alert for this parcel.',
    details,
  };
}

export function ServiceAlertNote({ alert }: { alert: unknown }) {
  const described = describeServiceAlert(alert);
  if (!described) return null;
  return (
    <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="note">
      <p className="flex items-center gap-1.5 font-medium">
        <AlertTriangle className="size-4 shrink-0 text-warning" aria-hidden />
        Courier service alert
      </p>
      <p className="mt-1 break-words">{described.message}</p>
      {described.details.length > 0 ? (
        <dl className="mt-1 space-y-0.5 text-xs text-muted-foreground">
          {described.details.map((detail) => (
            <div key={detail.label} className="flex gap-1.5">
              <dt className="font-medium text-foreground">{detail.label}:</dt>
              <dd className="break-words">{detail.value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      <p className="mt-1 text-xs text-muted-foreground">The parcel is booked; this alert is courier-side information about its handling.</p>
    </div>
  );
}
