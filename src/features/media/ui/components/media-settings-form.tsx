'use client';

import * as React from 'react';
import { toast } from 'sonner';
import { Loader2, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { FormField } from '@/components/shared/form-field';
import { cn } from '@/lib/utils';
import type { MediaSettings } from '@/lib/settings';
import {
  migrateMediaProviderAction,
  purgeRecycleBinAction,
  registerMediaFilesAction,
  rebuildMediaReferencesAction,
  saveMediaSettingsAction,
  verifyMediaStorageAction,
} from '../../server/actions';
import { formatSize } from './media-viewer';

const DEFAULT_MIMES = [
  'image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/svg+xml',
  'application/pdf', 'text/plain', 'text/markdown', 'text/csv',
  'video/mp4', 'video/webm', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'video/ogg',
];

/**
 * Media settings: storage backend, canonical base URL, upload restrictions
 * and recycle-bin policy. Credentials intentionally absent — S3 keys come
 * from MEDIA_S3_* environment variables. Saving never moves files; the
 * migration action below copies + verifies first, then flips the rows.
 */
export function MediaSettingsForm({
  initial,
  providerStatus,
}: {
  initial: MediaSettings;
  providerStatus: { ok: boolean; message: string };
}) {
  const [provider, setProvider] = React.useState<'LOCAL' | 'S3'>(initial.provider);
  const [baseMediaUrl, setBaseMediaUrl] = React.useState(initial.baseMediaUrl);
  const [localRoot, setLocalRoot] = React.useState(initial.localRoot);
  const [s3Endpoint, setS3Endpoint] = React.useState(initial.s3Endpoint);
  const [s3Region, setS3Region] = React.useState(initial.s3Region);
  const [s3Bucket, setS3Bucket] = React.useState(initial.s3Bucket);
  const [s3PathStyle, setS3PathStyle] = React.useState(initial.s3PathStyle);
  const [maxMb, setMaxMb] = React.useState(String(Math.round(initial.maxFileSizeBytes / (1024 * 1024) * 10) / 10));
  const [maxFiles, setMaxFiles] = React.useState(String(initial.maxFilesPerUpload));
  const [allowedMimeTypes, setAllowedMimeTypes] = React.useState(initial.allowedMimeTypes.join('\n'));
  const [allowedExtensions, setAllowedExtensions] = React.useState(initial.allowedExtensions.join(', '));
  const [retentionDays, setRetentionDays] = React.useState(String(initial.recycleBinRetentionDays));
  const [autoPurge, setAutoPurge] = React.useState(initial.autoPurgeRecycleBin);
  const [saving, setSaving] = React.useState(false);
  const [verifying, setVerifying] = React.useState(false);
  const [status, setStatus] = React.useState(providerStatus);
  const [busyAction, setBusyAction] = React.useState<string | null>(null);

  const save = async () => {
    setSaving(true);
    const res = await saveMediaSettingsAction({
      provider,
      baseMediaUrl,
      localRoot,
      s3Endpoint,
      s3Region,
      s3Bucket,
      s3PathStyle,
      maxFileSizeBytes: Math.round(Number(maxMb) * 1024 * 1024),
      maxFilesPerUpload: Number(maxFiles),
      allowedMimeTypes: allowedMimeTypes.split(/[\n,]/).map((m) => m.trim()).filter(Boolean),
      allowedExtensions: allowedExtensions.split(/[\n,]/).map((e) => e.trim()).filter(Boolean),
      recycleBinRetentionDays: Number(retentionDays),
      autoPurgeRecycleBin: autoPurge,
    });
    setSaving(false);
    if (res.ok) toast.success('Media settings saved.');
    else toast.error(res.error);
  };

  const verify = async (kind: 'LOCAL' | 'S3') => {
    setVerifying(true);
    const res = await verifyMediaStorageAction({ kind });
    setVerifying(false);
    if (res.ok) {
      setStatus(res.data);
      if (res.data.ok) toast.success(res.data.message);
      else toast.error(res.data.message);
    } else {
      toast.error(res.error);
    }
  };

  const runAction = async (name: string, action: () => Promise<{ ok: boolean; error?: string; data?: unknown }>, doneMessage: string) => {
    setBusyAction(name);
    const res = await action();
    setBusyAction(null);
    if (res.ok) toast.success(doneMessage);
    else toast.error(res.error ?? 'Action failed.');
  };

  const otherProvider: 'LOCAL' | 'S3' = provider === 'LOCAL' ? 'S3' : 'LOCAL';

  return (
    <div className="space-y-6">
      <section className="space-y-4 rounded-lg border p-4" aria-labelledby="media-storage-heading">
        <div className="flex flex-wrap items-center gap-2">
          <h2 id="media-storage-heading" className="text-base font-semibold">Storage</h2>
          <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium', status.ok ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300' : 'bg-destructive/10 text-destructive')}>
            {status.ok ? <ShieldCheck className="size-3.5" /> : <TriangleAlert className="size-3.5" />}
            {status.message}
          </span>
          <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => void verify(provider)} disabled={verifying}>
            {verifying ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />} Verify connection
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField label="Storage destination" id="media-provider" hint="Switching copies and verifies every file first — use the migration below, not a plain save.">
            <select id="media-provider" value={provider} onChange={(e) => setProvider(e.target.value as 'LOCAL' | 'S3')} className="h-9 w-full rounded-md border bg-background px-2 text-sm">
              <option value="LOCAL">Local filesystem</option>
              <option value="S3">S3-compatible object storage</option>
            </select>
          </FormField>
          <FormField label="Base media URL" id="media-base-url" hint="Empty uses /media. Absolute URLs point every media link at a CDN/front door.">
            <Input id="media-base-url" value={baseMediaUrl} onChange={(e) => setBaseMediaUrl(e.target.value)} placeholder="/media" />
          </FormField>
        </div>
        {provider === 'LOCAL' ? (
          <FormField label="Local media root" id="media-local-root" hint="Empty uses UPLOAD_DIR (the persistent Docker volume).">
            <Input id="media-local-root" value={localRoot} onChange={(e) => setLocalRoot(e.target.value)} placeholder="/app/storage" />
          </FormField>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="S3 endpoint" id="media-s3-endpoint" hint="Empty for AWS. Set for R2/MinIO custom endpoints.">
              <Input id="media-s3-endpoint" value={s3Endpoint} onChange={(e) => setS3Endpoint(e.target.value)} placeholder="https://<account>.r2.cloudflarestorage.com" />
            </FormField>
            <FormField label="Region" id="media-s3-region">
              <Input id="media-s3-region" value={s3Region} onChange={(e) => setS3Region(e.target.value)} placeholder="auto" />
            </FormField>
            <FormField label="Bucket" id="media-s3-bucket">
              <Input id="media-s3-bucket" value={s3Bucket} onChange={(e) => setS3Bucket(e.target.value)} placeholder="bms-media" />
            </FormField>
            <label className="flex items-center gap-2 self-end pb-2 text-sm">
              <input type="checkbox" checked={s3PathStyle} onChange={(e) => setS3PathStyle(e.target.checked)} className="size-4" />
              Path-style addressing (MinIO and similar)
            </label>
            <p className="text-xs text-muted-foreground sm:col-span-2">
              Access keys are never entered here. Set <code className="font-mono">MEDIA_S3_ACCESS_KEY_ID</code>,{' '}
              <code className="font-mono">MEDIA_S3_SECRET_ACCESS_KEY</code> and optionally{' '}
              <code className="font-mono">MEDIA_S3_SESSION_TOKEN</code> as environment secrets on the server.
            </p>
          </div>
        )}
        <div className="flex flex-wrap gap-2 border-t pt-3">
          <Button type="button" variant="outline" size="sm" onClick={() => void runAction('register', () => registerMediaFilesAction({}), 'Existing files registered and references rebuilt.')}>
            {busyAction === 'register' ? <Loader2 className="size-4 animate-spin" /> : null} Register existing files
          </Button>
          <Button type="button" variant="outline" size="sm" onClick={() => void runAction('refs', () => rebuildMediaReferencesAction({}), 'References rebuilt from current records.')}>
            {busyAction === 'refs' ? <Loader2 className="size-4 animate-spin" /> : null} Rebuild references
          </Button>
          <Button
            type="button" variant="secondary" size="sm"
            onClick={() => void runAction('migrate', () => migrateMediaProviderAction({ target: otherProvider }), `Library migrated to ${otherProvider === 'LOCAL' ? 'local storage' : 'S3'} — URLs unchanged.`)}
          >
            {busyAction === 'migrate' ? <Loader2 className="size-4 animate-spin" /> : null}
            Migrate library to {otherProvider === 'LOCAL' ? 'local storage' : 'S3'}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Migration copies every live file to the other backend, verifies sizes/checksums, and only then flips the catalogue. If verification fails, nothing changes.
          Save the target backend&apos;s connection fields above first, then run the migration.
        </p>
      </section>

      <section className="space-y-4 rounded-lg border p-4" aria-labelledby="media-upload-heading">
        <h2 id="media-upload-heading" className="text-base font-semibold">Upload restrictions</h2>
        <div className="grid gap-3 sm:grid-cols-3">
          <FormField label="Maximum file size (MB)" id="media-max-size">
            <Input id="media-max-size" type="number" min="0.1" step="0.5" value={maxMb} onChange={(e) => setMaxMb(e.target.value)} />
          </FormField>
          <FormField label="Maximum files per upload" id="media-max-files">
            <Input id="media-max-files" type="number" min="1" value={maxFiles} onChange={(e) => setMaxFiles(e.target.value)} />
          </FormField>
          <FormField label="Recycle-bin retention (days)" id="media-retention">
            <Input id="media-retention" type="number" min="0" value={retentionDays} onChange={(e) => setRetentionDays(e.target.value)} />
          </FormField>
        </div>
        <FormField label="Allowed MIME types" id="media-allowed-mimes" hint="One per line. Content is sniffed server-side — a renamed file cannot sneak past these.">
          <textarea id="media-allowed-mimes" value={allowedMimeTypes} onChange={(e) => setAllowedMimeTypes(e.target.value)} rows={6} className="w-full rounded-md border bg-background px-2 py-1.5 font-mono text-xs" />
        </FormField>
        <div className="flex flex-wrap items-center gap-2">
          <FormField label="Allowed extensions" id="media-allowed-exts" hint="Comma-separated, without dots.">
            <Input id="media-allowed-exts" value={allowedExtensions} onChange={(e) => setAllowedExtensions(e.target.value)} className="sm:w-96" />
          </FormField>
          <Button type="button" variant="ghost" size="sm" onClick={() => { setAllowedMimeTypes(DEFAULT_MIMES.join('\n')); }}>
            Restore default MIME list
          </Button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={autoPurge} onChange={(e) => setAutoPurge(e.target.checked)} className="size-4" />
          Automatically purge recycle-bin items older than the retention period (referenced files are always kept)
        </label>
        <p className="text-xs text-muted-foreground">
          Current limit: {formatSize(Math.round(Number(maxMb || 0) * 1024 * 1024))} per file. Changes apply to new uploads immediately; existing files are unaffected.
        </p>
      </section>

      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 className="size-4 animate-spin" /> : null} Save media settings
        </Button>
        <Button type="button" variant="outline" onClick={() => void runAction('purge', () => purgeRecycleBinAction({}), 'Expired recycle-bin items purged.')}>
          {busyAction === 'purge' ? <Loader2 className="size-4 animate-spin" /> : null} Purge expired recycle-bin items now
        </Button>
      </div>
    </div>
  );
}
