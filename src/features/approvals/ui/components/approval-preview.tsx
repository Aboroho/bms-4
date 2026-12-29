import { AlertTriangle } from 'lucide-react';

import { cn } from '@/lib/utils';
import type { ApprovalItemView } from '../../shared';

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '(empty)';
  if (typeof value === 'string') return value.length > 220 ? `${value.slice(0, 220)}…` : value;
  return JSON.stringify(value);
}

/**
 * Renders a handler preview (current vs proposed) for one approval item.
 * Content handlers produce a `changes` list; media handlers produce
 * current/proposed gallery data. Unknown shapes fall back to JSON.
 */
export function ApprovalItemPreview({ item }: { item: ApprovalItemView }) {
  const preview = asRecord(item.preview);
  if (!preview) {
    return <pre className="max-h-64 overflow-auto rounded-md bg-muted/40 p-3 text-xs">{JSON.stringify(item.preview, null, 2)}</pre>;
  }

  const changes = Array.isArray(preview.changes) ? (preview.changes as Array<Record<string, unknown>>) : null;
  const hasGallery = 'proposedGallery' in preview || 'currentGallery' in preview;

  return (
    <div className="space-y-3">
      <p className="text-sm">
        <span className="font-medium">{String(preview.productTitle ?? item.title ?? '—')}</span>
        {preview.baseSku ? <span className="text-muted-foreground"> · {String(preview.baseSku)}</span> : null}
        {preview.productVersion !== undefined ? (
          <span className="text-muted-foreground"> · product v{String(preview.productVersion)}</span>
        ) : null}
      </p>

      {changes ? (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="px-3 py-2 font-medium">Field</th>
                <th className="px-3 py-2 font-medium">Current</th>
                <th className="px-3 py-2 font-medium">Proposed</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change, index) => (
                <tr key={index} className="border-b last:border-0 align-top">
                  <td className="px-3 py-2 font-medium">{String(change.field)}</td>
                  <td className="max-w-xs px-3 py-2 text-muted-foreground">{stringifyValue(change.from)}</td>
                  <td className={cn('max-w-xs px-3 py-2', stringifyValue(change.to) !== stringifyValue(change.from) && 'font-medium')}>
                    {stringifyValue(change.to)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {hasGallery ? <GalleryPreview preview={preview} /> : null}

      {!changes && !hasGallery ? (
        <pre className="max-h-64 overflow-auto rounded-md bg-muted/40 p-3 text-xs">{JSON.stringify(preview, null, 2)}</pre>
      ) : null}
    </div>
  );
}

function GalleryPreview({ preview }: { preview: Record<string, unknown> }) {
  const current = Array.isArray(preview.currentGallery) ? (preview.currentGallery as Array<Record<string, unknown>>) : [];
  const proposedRaw = preview.proposedGallery;
  const proposed = Array.isArray(proposedRaw) ? (proposedRaw as Array<Record<string, unknown>>) : null;

  const renderList = (label: string, list: Array<Record<string, unknown>> | null, note?: string) => (
    <div>
      <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
      {list && list.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {list.map((image, index) => {
            const url = typeof image.url === 'string' ? image.url : '';
            const external = image.external === true || (url !== '' && !url.startsWith('/'));
            return (
              <figure key={index} className="w-28">
                {url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={url} alt={typeof image.alt === 'string' ? image.alt : ''} className="h-20 w-28 rounded-md border object-cover" />
                ) : (
                  <div className="flex h-20 w-28 items-center justify-center rounded-md border bg-muted/40 text-xs text-muted-foreground">no image</div>
                )}
                <figcaption className="mt-1 text-[11px] leading-tight text-muted-foreground">
                  {typeof image.alt === 'string' && image.alt ? image.alt : '—'}
                  {external ? (
                    <span className="mt-0.5 flex items-center gap-1 text-amber-600">
                      <AlertTriangle className="size-3" /> imported on approval
                    </span>
                  ) : null}
                  {external && !image.source ? (
                    <span className="mt-0.5 block text-xs text-muted-foreground">Licence unverified — no source metadata proposed</span>
                  ) : null}
                </figcaption>
              </figure>
            );
          })}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{note ?? '(empty gallery)'}</p>
      )}
    </div>
  );

  return (
    <div className="space-y-3">
      <div className="grid gap-1 text-sm sm:grid-cols-2">
        <p>
          <span className="text-muted-foreground">Current primary: </span>
          {typeof preview.currentPrimaryImage === 'string' && preview.currentPrimaryImage ? preview.currentPrimaryImage : '(none)'}
        </p>
        <p>
          <span className="text-muted-foreground">Proposed primary: </span>
          {typeof preview.proposedPrimaryImage === 'string' && preview.proposedPrimaryImage ? preview.proposedPrimaryImage : '(kept)'}
        </p>
      </div>
      {renderList('Current gallery', current)}
      {renderList('Proposed gallery', proposed, typeof proposedRaw === 'string' ? proposedRaw : undefined)}
    </div>
  );
}
