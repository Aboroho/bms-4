import 'server-only';

import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { uploadDir } from '@/lib/storage';
import type { AttachmentKind } from '../domain/attachment-policy';

/**
 * Durable file storage for chat attachments, under the same UPLOAD_DIR root
 * as generic uploads (so the Docker `bms_uploads` volume covers it):
 *
 *   communications/staging/<uploadId>.<ext>   — staff uploads awaiting send
 *   communications/staging/<uploadId>.json    — binding manifest (owner!)
 *   communications/messages/<messageId>/<f>   — persisted message media
 *
 * Browser-facing payloads only ever carry the opaque CommunicationAttachment
 * id; the protected media endpoint resolves the storageKey server-side.
 * Absolute paths never leave the server.
 */

function commsRoot(): string {
  return path.join(uploadDir(), 'communications');
}

/** Resolves a relative storageKey to an absolute path, or null when it escapes the storage root (or is not a communications key). */
export function resolveStorageKey(storageKey: string): string | null {
  if (!storageKey.startsWith('communications/')) return null;
  const root = path.resolve(uploadDir());
  const resolved = path.resolve(root, storageKey);
  const relative = path.relative(root, resolved);
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return null;
  return resolved;
}

/** Sanitizes a client-supplied filename for display/storage (never used as a path component). */
export function sanitizeAttachmentFilename(filename: string | null | undefined): string {
  const base = (filename ?? '').split(/[\\/]/).pop()?.trim() ?? '';
  const cleaned = base.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').slice(0, 120);
  return cleaned.length > 0 ? cleaned : 'file';
}

export type MessageMediaLocation = { storageKey: string; absolutePath: string };

/** Reserves a fresh location for one message’s media file (directory created). */
export async function allocateMessageMediaLocation(messageId: string, extension: string): Promise<MessageMediaLocation> {
  const safeExt = /^[a-z0-9]{1,8}$/.test(extension) ? extension : 'bin';
  const dir = path.join(commsRoot(), 'messages', messageId);
  await fs.mkdir(dir, { recursive: true });
  const name = `${crypto.randomUUID()}.${safeExt}`;
  return {
    storageKey: `communications/messages/${messageId}/${name}`,
    absolutePath: path.join(dir, name),
  };
}

export async function writeStorageFile(absolutePath: string, data: Buffer): Promise<void> {
  await fs.mkdir(path.dirname(absolutePath), { recursive: true });
  await fs.writeFile(absolutePath, data);
}

export async function readStorageFile(storageKey: string): Promise<Buffer | null> {
  const absolute = resolveStorageKey(storageKey);
  if (!absolute) return null;
  try {
    return await fs.readFile(absolute);
  } catch {
    return null;
  }
}

export async function deleteStorageFile(storageKey: string): Promise<void> {
  const absolute = resolveStorageKey(storageKey);
  if (!absolute) return;
  await fs.rm(absolute, { force: true }).catch(() => undefined);
}

/* ------------------------------------------------------------------ */
/* Staged outbound uploads                                             */
/* ------------------------------------------------------------------ */

export type StagedUploadManifest = {
  uploadId: string;
  userId: string;
  conversationId: string;
  storeId: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
  createdAt: string;
};

function stagingDir(): string {
  return path.join(commsRoot(), 'staging');
}

function isSafeUploadId(uploadId: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(uploadId);
}

/**
 * Persists a staff upload to staging and returns its opaque uploadId. The
 * manifest binds the file to the uploading user, conversation and store —
 * the send command refuses any staged file whose binding does not match the
 * actor/conversation, so attachment handles cannot be replayed across
 * conversations or stores.
 */
export async function saveStagedUpload(params: {
  userId: string;
  conversationId: string;
  storeId: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  extension: string;
  bytes: Buffer;
}): Promise<StagedUploadManifest> {
  const uploadId = crypto.randomUUID();
  const safeExt = /^[a-z0-9]{1,8}$/.test(params.extension) ? params.extension : 'bin';
  const dir = stagingDir();
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${uploadId}.${safeExt}`), params.bytes);
  const manifest: StagedUploadManifest = {
    uploadId,
    userId: params.userId,
    conversationId: params.conversationId,
    storeId: params.storeId,
    filename: sanitizeAttachmentFilename(params.filename),
    mimeType: params.mimeType,
    kind: params.kind,
    sizeBytes: params.bytes.length,
    createdAt: new Date().toISOString(),
  };
  await fs.writeFile(path.join(dir, `${uploadId}.json`), JSON.stringify(manifest));
  return manifest;
}

export type LoadedStagedUpload = StagedUploadManifest & { absolutePath: string; bytes: Buffer };

/** Loads a staged upload (manifest + bytes). Returns null for unknown/malformed ids or missing files. */
export async function loadStagedUpload(uploadId: string): Promise<LoadedStagedUpload | null> {
  if (!isSafeUploadId(uploadId)) return null;
  const dir = stagingDir();
  let manifest: StagedUploadManifest;
  try {
    manifest = JSON.parse(await fs.readFile(path.join(dir, `${uploadId}.json`), 'utf8')) as StagedUploadManifest;
  } catch {
    return null;
  }
  if (manifest.uploadId !== uploadId) return null;
  // The data file’s extension is derived from the manifest MIME at save time;
  // locate it by listing the deterministic candidates is wasteful — instead
  // the file is stored with the extension recorded implicitly by name scan.
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  const dataName = entries.find((entry) => entry.startsWith(`${uploadId}.`) && !entry.endsWith('.json'));
  if (!dataName) return null;
  const absolutePath = path.join(dir, dataName);
  let bytes: Buffer;
  try {
    bytes = await fs.readFile(absolutePath);
  } catch {
    return null;
  }
  return { ...manifest, absolutePath, bytes };
}

export async function deleteStagedUpload(uploadId: string): Promise<void> {
  if (!isSafeUploadId(uploadId)) return;
  const dir = stagingDir();
  const entries = await fs.readdir(dir).catch(() => [] as string[]);
  for (const entry of entries) {
    if (entry.startsWith(`${uploadId}.`)) {
      await fs.rm(path.join(dir, entry), { force: true }).catch(() => undefined);
    }
  }
}

/**
 * Promotes a staged upload into permanent per-message storage (copy).
 * Deliberately NON-destructive: an idempotent resubmission of the same send
 * attempt must still be able to resolve its staged handles and discover the
 * units that already went out, instead of failing on a consumed file. The
 * staging pair is reclaimed by age-based pruning (`pruneStaleStagedUploads`,
 * run on every new staging), never by the send itself.
 */
export async function promoteStagedUpload(uploadId: string, messageId: string, extension: string): Promise<string> {
  const staged = await loadStagedUpload(uploadId);
  if (!staged) throw new Error('Staged upload no longer exists.');
  const location = await allocateMessageMediaLocation(messageId, extension);
  await fs.copyFile(staged.absolutePath, location.absolutePath);
  return location.storageKey;
}

/** Best-effort housekeeping: drops staged uploads (and orphan data files) older than the window. */
export async function pruneStaleStagedUploads(maxAgeMs = 60 * 60 * 1000): Promise<void> {
  const dir = stagingDir();
  let entries: string[];
  try {
    entries = await fs.readdir(dir);
  } catch {
    return;
  }
  const cutoff = Date.now() - maxAgeMs;
  for (const entry of entries) {
    try {
      const stat = await fs.stat(path.join(dir, entry));
      if (stat.mtimeMs < cutoff) await fs.rm(path.join(dir, entry), { force: true });
    } catch {
      // best-effort only
    }
  }
}
