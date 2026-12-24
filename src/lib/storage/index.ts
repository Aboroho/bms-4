import 'server-only';

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { maxUploadBytes, uploadSizeErrorMessage } from './upload-limit';

/**
 * Local file storage for product images.
 *
 * Uploads are written outside the build output (./storage/uploads by default,
 * or UPLOAD_DIR) and served through /api/uploads/[...path]. Files are validated
 * by MIME type and size before being written; the size limit comes from the
 * shared resolver in ./upload-limit.ts (5 MB default, safe env override) and is
 * resolved per call so it always matches the API route. Swapping in S3 later
 * only needs this module to change.
 */
const DEFAULT_DIR = path.join(process.cwd(), 'storage', 'uploads');
const ALLOWED = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif']);

export function uploadDir(): string {
  return process.env.UPLOAD_DIR ? path.resolve(process.env.UPLOAD_DIR) : DEFAULT_DIR;
}

export type StoredFile = { url: string; path: string; bytes: number; contentType: string };

export async function saveUpload(file: File): Promise<StoredFile> {
  if (!ALLOWED.has(file.type)) {
    throw new Error('Only JPEG, PNG, WEBP, GIF or AVIF images are allowed.');
  }
  // The same resolved limit the API route enforces (5 MB default; a blank or
  // invalid MAX_UPLOAD_BYTES falls back rather than becoming zero). Exactly at
  // the limit is accepted.
  const maxBytes = maxUploadBytes();
  if (file.size > maxBytes) {
    throw new Error(uploadSizeErrorMessage(maxBytes));
  }
  const buffer = Buffer.from(await file.arrayBuffer());
  const ext = file.type.split('/')[1].replace('jpeg', 'jpg');
  const name = `${Date.now()}-${crypto.randomBytes(6).toString('hex')}.${ext}`;
  const dir = uploadDir();
  await fs.mkdir(dir, { recursive: true });
  const target = path.join(dir, name);
  await fs.writeFile(target, buffer);
  return { url: `/api/uploads/${name}`, path: target, bytes: file.size, contentType: file.type };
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

export async function deleteUpload(url: string): Promise<void> {
  if (!url.startsWith('/api/uploads/')) return;
  const relative = url.slice('/api/uploads/'.length);
  const target = resolveUpload(relative);
  if (!target) return;
  await fs.rm(target, { force: true });
}

export function isValidImageUrl(url: string): boolean {
  if (url.startsWith('/api/uploads/')) return true;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
