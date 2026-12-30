import { AlertTriangle } from 'lucide-react';

import { cn } from '@/lib/utils';
import type { ApprovalItemView } from '../../shared';

/**
 * Renders a handler preview (complete current vs proposed values) for one
 * approval item. Values are NEVER truncated in the stored preview; long
 * values render collapsed with an obvious expand action so the full text
 * is always inspectable before approving. Text renders as React text
 * (never HTML), so generated descriptions cannot inject markup.
 *
 * Content handlers produce a `changes` list (with per-field
 * added/changed/cleared/unchanged kinds); media handlers produce
 * current/proposed primary + gallery data with source/licence metadata;
 * variant-media handlers produce a single current/proposed image. Unknown
 * shapes fall back to pretty JSON.
 */

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

const KIND_STYLES: Record<string, string> = {
  added: 'bg-emerald-100 text-emerald-800',
  changed: 'bg-amber-100 text-amber-800',
  cleared: 'bg-red-100 text-red-800',
  unchanged: 'bg-muted text-muted-foreground',
};

function KindBadge({ kind }: { kind: string }) {
  return (
    <span className={cn('inline-flex rounded-full px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wide', KIND_STYLES[kind] ?? KIND_STYLES.changed)}>
      {kind}
    </span>
  );
}

const LONG_TEXT_THRESHOLD = 240;

/** Complete value rendering: short values inline, long values expandable. */
function ValueCell({ value }: { value: unknown }) {
  if (value === null || value === undefined || value === '') {
    return <span className="text-muted-foreground">(empty)</span>;
  }
  if (typeof value === 'string') {
    if (value.length <= LONG_TEXT_THRESHOLD) return <span className="whitespace-pre-wrap break-words">{value}</span>;
    return (
      <span className="block">
        <span className="whitespace-pre-wrap break-words">{value.slice(0, LONG_TEXT_THRESHOLD)}…</span>
        <details className="mt-1">
          <summary className="cursor-pointer text-xs font-medium text-primary hover:underline">
            Show full value ({value.length} characters)
          </summary>
          <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-xs">{value}</pre>
        </details>
      </span>
    );
  }
  const pretty = JSON.stringify(value, null, 2);
  if (pretty.length <= LONG_TEXT_THRESHOLD) {
    return <pre className="whitespace-pre-wrap break-words text-xs">{pretty}</pre>;
  }
  return (
    <span className="block">
      <pre className="max-h-24 overflow-hidden whitespace-pre-wrap break-words text-xs">{pretty.slice(0, LONG_TEXT_THRESHOLD)}…</pre>
      <details className="mt-1">
        <summary className="cursor-pointer text-xs font-medium text-primary hover:underline">Show full value</summary>
        <pre className="mt-1 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted/40 p-2 text-xs">{pretty}</pre>
      </details>
    </span>
  );
}

function SourceMeta({ source, external }: { source: Record<string, unknown> | null; external: boolean }) {
  if (!external) {
    return <span className="block text-muted-foreground">BMS media library</span>;
  }
  return (
    <span className="block space-y-0.5">
      <span className="flex items-center gap-1 text-amber-600">
        <AlertTriangle className="size-3" /> External — imported on approval
      </span>
      {source ? (
        <>
          {typeof source.provider === 'string' && source.provider ? (
            <span className="block">Provider: {source.provider}</span>
          ) : null}
          {typeof source.pageUrl === 'string' && source.pageUrl ? (
            <span className="block">
              Source:{' '}
              <a href={source.pageUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">
                {source.pageUrl}
              </a>
            </span>
          ) : null}
          {typeof source.attribution === 'string' && source.attribution ? (
            <span className="block">Attribution: {source.attribution}</span>
          ) : null}
          {typeof source.license === 'string' && source.license ? (
            <span className="block">Licence: {source.license} (provider-reported, unverified)</span>
          ) : (
            <span className="block">Licence: unknown / unverified</span>
          )}
        </>
      ) : (
        <span className="block">Licence unverified — no source metadata proposed</span>
      )}
    </span>
  );
}

function ImageFigure({
  url,
  alt,
  position,
  kind,
  source,
}: {
  url: unknown;
  alt?: unknown;
  position?: number;
  kind?: unknown;
  source?: unknown;
}) {
  const src = typeof url === 'string' && url ? url : '';
  const external = kind === 'external' || (kind === undefined && src !== '' && !src.startsWith('/'));
  return (
    <figure className="w-28">
      {src ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt={typeof alt === 'string' ? alt : ''} className="h-20 w-28 rounded-md border object-cover" />
      ) : (
        <div className="flex h-20 w-28 items-center justify-center rounded-md border bg-muted/40 text-xs text-muted-foreground">no image</div>
      )}
      <figcaption className="mt-1 text-[11px] leading-tight text-muted-foreground">
        {position !== undefined ? <span className="font-medium">#{position + 1} </span> : null}
        {typeof alt === 'string' && alt ? alt : '—'}
        <SourceMeta source={asRecord(source)} external={external} />
      </figcaption>
    </figure>
  );
}

export function ApprovalItemPreview({ item }: { item: ApprovalItemView }) {
  const preview = asRecord(item.preview);
  if (!preview) {
    return <pre className="max-h-64 overflow-auto rounded-md bg-muted/40 p-3 text-xs">{JSON.stringify(item.preview, null, 2)}</pre>;
  }

  const changes = Array.isArray(preview.changes) ? (preview.changes as Array<Record<string, unknown>>) : null;
  const hasGallery = 'proposedGallery' in preview || 'currentGallery' in preview;
  const hasSingleImage = 'proposedImage' in preview || 'currentImage' in preview;
  const variant = asRecord(preview.variant);

  return (
    <div className="space-y-3">
      <p className="text-sm">
        <span className="font-medium">{String(preview.productTitle ?? item.title ?? '—')}</span>
        {preview.baseSku ? <span className="text-muted-foreground"> · {String(preview.baseSku)}</span> : null}
        {preview.productId ? <span className="font-mono text-xs text-muted-foreground"> · {String(preview.productId)}</span> : null}
        {preview.productVersion !== undefined ? (
          <span className="text-muted-foreground"> · product v{String(preview.productVersion)}</span>
        ) : null}
        {variant ? (
          <span className="text-muted-foreground">
            {' '}· variant {String(variant.sku ?? '')}
            {typeof variant.label === 'string' && variant.label ? ` (${variant.label})` : ''}
          </span>
        ) : null}
      </p>

      {changes && changes.length > 0 ? (
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b bg-muted/40">
                <th className="px-3 py-2 font-medium">Field</th>
                <th className="px-3 py-2 font-medium">Change</th>
                <th className="px-3 py-2 font-medium">Current</th>
                <th className="px-3 py-2 font-medium">Proposed</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((change, index) => (
                <tr key={index} className="border-b last:border-0 align-top">
                  <td className="px-3 py-2 font-medium">
                    {String(change.label ?? change.field)}
                    {change.label && change.field !== change.label ? (
                      <span className="block font-mono text-[11px] font-normal text-muted-foreground">{String(change.field)}</span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    <KindBadge kind={typeof change.kind === 'string' ? change.kind : 'changed'} />
                  </td>
                  <td className="max-w-md px-3 py-2 text-muted-foreground">
                    <ValueCell value={change.from} />
                  </td>
                  <td className={cn('max-w-md px-3 py-2', change.kind !== 'unchanged' && 'font-medium')}>
                    <ValueCell value={change.to} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {hasGallery ? <GalleryPreview preview={preview} /> : null}
      {hasSingleImage ? <SingleImagePreview preview={preview} /> : null}

      {!changes && !hasGallery && !hasSingleImage ? (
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
          {list.map((image, index) => (
            <ImageFigure
              key={index}
              url={image.url}
              alt={image.alt}
              position={index}
              kind={image.kind}
              source={image.source}
            />
          ))}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">{note ?? '(empty gallery)'}</p>
      )}
    </div>
  );

  const renderPrimary = (label: string, url: unknown, kind: unknown) => {
    const src = typeof url === 'string' && url && url !== '(kept)' ? url : '';
    return (
      <div>
        <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">{label}</p>
        {src ? (
          <ImageFigure url={src} kind={kind} />
        ) : (
          <p className="text-sm text-muted-foreground">{typeof url === 'string' && url ? url : '(none)'}</p>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-6">
        {renderPrimary('Current primary', preview.currentPrimaryImage, preview.currentPrimaryKind)}
        {renderPrimary('Proposed primary', preview.proposedPrimaryImage, preview.proposedPrimaryKind)}
      </div>
      {renderList('Current gallery', current)}
      {renderList('Proposed gallery', proposed, typeof proposedRaw === 'string' ? proposedRaw : undefined)}
    </div>
  );
}

function SingleImagePreview({ preview }: { preview: Record<string, unknown> }) {
  const current = asRecord(preview.currentImage);
  const proposedRaw = preview.proposedImage;
  const proposed = asRecord(proposedRaw);
  return (
    <div className="flex flex-wrap gap-6">
      <div>
        <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Current variant image</p>
        <ImageFigure url={current?.url} kind={current?.kind} />
      </div>
      <div>
        <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">Proposed variant image</p>
        {proposed ? (
          <ImageFigure url={proposed.url} kind={proposed.kind} source={proposed.source} />
        ) : (
          <p className="text-sm text-muted-foreground">{typeof proposedRaw === 'string' ? proposedRaw : '(unchanged)'}</p>
        )}
      </div>
    </div>
  );
}
