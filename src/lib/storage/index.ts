import 'server-only';

import path from 'node:path';

/**
 * Legacy local-storage anchors, retained for compatibility only.
 *
 * All uploads now go through the central media library
 * (`src/features/media`), which owns validation, provider abstraction
 * (local/S3) and URL generation. This module survives only because:
 * - `uploadDir()` is the historical UPLOAD_DIR default the Kubernetes/Docker
 *   volume mounts at /app/storage (the media local provider defaults here);
 * - `resolveUpload()` reads pre-library flat files for the legacy
 *   `/api/uploads/…` shim and the branding fallback until the one-time
 *   "register existing files" backfill catalogues them.
 */
const DEFAULT_DIR = path.join(process.cwd(), 'storage', 'uploads');

export function uploadDir(): string {
  return process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : DEFAULT_DIR;
}

export function resolveUpload(relativePath: string): string | null {
  const root = path.resolve(uploadDir());
  const resolved = path.resolve(root, relativePath);
  const relative = path.relative(root, resolved);
  // A plain startsWith check accepts sibling paths such as uploads-backup.
  // Require a non-empty relative path fully contained under the upload root.
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return resolved;
}

export function isValidImageUrl(url: string): boolean {
  if (url.startsWith('/api/uploads/') || url.startsWith('/media/')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
