import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/*
 * Image upload size validation.
 *
 * The bug this pins down: `Number(process.env.MAX_UPLOAD_BYTES ?? 5MB)` turned
 * the empty string shipped in .env.example into 0 bytes, so every image was
 * rejected as too large. The shared parser must fall back to the 5 MB default
 * for missing, blank and invalid values, honour valid positive integers, and
 * the API route and the storage layer must enforce the SAME resolved limit —
 * accepting a file exactly at the limit and rejecting anything larger.
 */

vi.mock('@/lib/auth/authorize', () => ({
  requireAnyPermission: vi.fn(async () => ({ id: 'user-1', name: 'Tester', isSuperAdmin: true })),
}));

import {
  DEFAULT_MAX_UPLOAD_BYTES,
  formatUploadLimit,
  maxUploadBytes,
  parseMaxUploadBytes,
  uploadSizeErrorMessage,
} from '@/lib/storage/upload-limit';
import { saveUpload } from '@/lib/storage';
import { POST } from '@/app/api/uploads/route';
import { requireAnyPermission } from '@/lib/auth/authorize';

const FIVE_MB = 5 * 1024 * 1024; // 5_242_880
const originalMaxUploadBytes = process.env.MAX_UPLOAD_BYTES;
const originalUploadDir = process.env.UPLOAD_DIR;
let uploadRoot: string;

/** A JPEG-typed file of exactly `bytes` bytes with a valid JPEG signature. */
function jpegFile(bytes: number, name = 'photo.jpg'): File {
  const buffer = new Uint8Array(bytes);
  if (bytes >= 3) {
    buffer[0] = 0xff;
    buffer[1] = 0xd8;
    buffer[2] = 0xff;
  }
  return new File([buffer], name, { type: 'image/jpeg' });
}

function uploadRequest(file: File): Request {
  const body = new FormData();
  body.append('file', file);
  return new Request('https://bms.test/api/uploads', { method: 'POST', body });
}

beforeEach(() => {
  uploadRoot = mkdtempSync(path.join(tmpdir(), 'bms-upload-limit-'));
  process.env.UPLOAD_DIR = uploadRoot;
  delete process.env.MAX_UPLOAD_BYTES;
});

afterEach(() => {
  if (originalMaxUploadBytes === undefined) delete process.env.MAX_UPLOAD_BYTES;
  else process.env.MAX_UPLOAD_BYTES = originalMaxUploadBytes;
  if (originalUploadDir === undefined) delete process.env.UPLOAD_DIR;
  else process.env.UPLOAD_DIR = originalUploadDir;
  rmSync(uploadRoot, { recursive: true, force: true });
});

describe('parseMaxUploadBytes', () => {
  it('uses the 5 MB default for a missing (undefined) value', () => {
    expect(parseMaxUploadBytes(undefined)).toBe(FIVE_MB);
    expect(parseMaxUploadBytes(null)).toBe(FIVE_MB);
  });

  it('uses the 5 MB default for empty and whitespace-only values — never zero', () => {
    expect(parseMaxUploadBytes('')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('   ')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('\t\n')).toBe(FIVE_MB);
  });

  it('falls back to the default for invalid, zero and negative values', () => {
    expect(parseMaxUploadBytes('abc')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('0')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('-5')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('-5242880')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('12.5')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('1e6')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('5MB')).toBe(FIVE_MB);
    expect(parseMaxUploadBytes('Infinity')).toBe(FIVE_MB);
  });

  it('interprets valid positive integer values as bytes, trimmed', () => {
    expect(parseMaxUploadBytes('1')).toBe(1);
    expect(parseMaxUploadBytes('1048576')).toBe(1048576);
    expect(parseMaxUploadBytes('  2097152  ')).toBe(2097152);
  });

  it('exposes the shared default as exactly 5,242,880 bytes', () => {
    expect(DEFAULT_MAX_UPLOAD_BYTES).toBe(5_242_880);
  });

  it('formats and describes the limit clearly', () => {
    expect(formatUploadLimit(FIVE_MB)).toBe('5 MB');
    expect(formatUploadLimit(1024 * 1024)).toBe('1 MB');
    expect(formatUploadLimit(512 * 1024)).toBe('512 KB');
    expect(formatUploadLimit(820)).toBe('820 bytes');
    expect(uploadSizeErrorMessage()).toContain('5 MB');
  });
});

describe('maxUploadBytes environment resolution', () => {
  it('reads process.env.MAX_UPLOAD_BYTES per call and falls back safely', () => {
    delete process.env.MAX_UPLOAD_BYTES;
    expect(maxUploadBytes()).toBe(FIVE_MB);
    process.env.MAX_UPLOAD_BYTES = '';
    expect(maxUploadBytes()).toBe(FIVE_MB); // the .env.example bug: '' must never become 0
    process.env.MAX_UPLOAD_BYTES = '   ';
    expect(maxUploadBytes()).toBe(FIVE_MB);
    process.env.MAX_UPLOAD_BYTES = 'not-a-number';
    expect(maxUploadBytes()).toBe(FIVE_MB);
    process.env.MAX_UPLOAD_BYTES = '0';
    expect(maxUploadBytes()).toBe(FIVE_MB);
    process.env.MAX_UPLOAD_BYTES = '-1';
    expect(maxUploadBytes()).toBe(FIVE_MB);
    process.env.MAX_UPLOAD_BYTES = '1048576';
    expect(maxUploadBytes()).toBe(1048576);
  });
});

describe('saveUpload (storage) size enforcement', () => {
  it('accepts a file exactly at the 5 MB default limit', async () => {
    const stored = await saveUpload(jpegFile(FIVE_MB));
    expect(stored.bytes).toBe(FIVE_MB);
    expect(stored.url).toMatch(/^\/api\/uploads\/.+\.jpg$/);
    expect(readdirSync(uploadRoot)).toHaveLength(1);
  });

  it('rejects a file one byte over the 5 MB limit with a message stating the limit', async () => {
    await expect(saveUpload(jpegFile(FIVE_MB + 1))).rejects.toThrow(/too large/i);
    await expect(saveUpload(jpegFile(FIVE_MB + 1))).rejects.toThrow(/5 MB/);
    expect(readdirSync(uploadRoot)).toHaveLength(0);
  });

  it('a blank MAX_UPLOAD_BYTES never disables uploads — 5 MB files still succeed', async () => {
    process.env.MAX_UPLOAD_BYTES = '';
    const stored = await saveUpload(jpegFile(FIVE_MB));
    expect(stored.bytes).toBe(FIVE_MB);
  });

  it('honours a valid custom byte limit exactly at and one byte over', async () => {
    process.env.MAX_UPLOAD_BYTES = '1048576'; // 1 MB
    const stored = await saveUpload(jpegFile(1048576));
    expect(stored.bytes).toBe(1048576);
    await expect(saveUpload(jpegFile(1048577))).rejects.toThrow(/1 MB/);
  });
});

describe('POST /api/uploads size enforcement', () => {
  it('accepts a file exactly at the 5 MB limit', async () => {
    const response = await POST(uploadRequest(jpegFile(FIVE_MB)));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url?: string; bytes?: number };
    expect(body.bytes).toBe(FIVE_MB);
    expect(body.url).toMatch(/^\/api\/uploads\//);
  });

  it('rejects a file exceeding 5 MB with HTTP 413 and a clear message', async () => {
    const response = await POST(uploadRequest(jpegFile(FIVE_MB + 1)));
    expect(response.status).toBe(413);
    const body = (await response.json()) as { error?: string };
    expect(body.error).toMatch(/too large/i);
    expect(body.error).toContain('5 MB');
  });

  it('a blank MAX_UPLOAD_BYTES never disables uploads through the API', async () => {
    process.env.MAX_UPLOAD_BYTES = '';
    const response = await POST(uploadRequest(jpegFile(FIVE_MB)));
    expect(response.status).toBe(200);
  });

  it('API and storage resolve the identical limit for a custom override', async () => {
    process.env.MAX_UPLOAD_BYTES = '1048576';
    // Exactly at the limit: accepted by both layers.
    expect((await POST(uploadRequest(jpegFile(1048576)))).status).toBe(200);
    await expect(saveUpload(jpegFile(1048576))).resolves.toMatchObject({ bytes: 1048576 });
    // One byte over: rejected by both layers with the same stated limit.
    const response = await POST(uploadRequest(jpegFile(1048577)));
    expect(response.status).toBe(413);
    expect(((await response.json()) as { error?: string }).error).toContain('1 MB');
    await expect(saveUpload(jpegFile(1048577))).rejects.toThrow(/1 MB/);
  });

  it('keeps the existing MIME type and file-signature validation', async () => {
    const wrongType = new File([new Uint8Array(10)], 'x.txt', { type: 'text/plain' });
    expect((await POST(uploadRequest(wrongType))).status).toBe(415);
    const wrongSignature = new File([new Uint8Array(10)], 'x.jpg', { type: 'image/jpeg' });
    expect((await POST(uploadRequest(wrongSignature))).status).toBe(415);
    expect((await POST(new Request('https://bms.test/api/uploads', { method: 'POST', body: new FormData() }))).status).toBe(400);
  });
});

describe('one shared limit across the codebase (source contracts)', () => {
  const read = (file: string) => readFileSync(file, 'utf8');

  it('the API route and the storage module both use the shared resolver and never parse the env themselves', () => {
    for (const file of ['src/app/api/uploads/route.ts', 'src/lib/storage/index.ts']) {
      const source = read(file);
      expect(source).toMatch(/from '@\/lib\/storage\/upload-limit'|from '\.\/upload-limit'/);
      expect(source).toContain('maxUploadBytes()');
      expect(source).not.toMatch(/Number\(process\.env\.MAX_UPLOAD_BYTES/);
      expect(source).not.toMatch(/5 \* 1024 \* 1024/);
    }
  });

  it('every client upload entry point uses the shared 5 MB default instead of a hardcoded limit', () => {
    for (const file of [
      'src/components/shared/image-picker.tsx',
      'src/features/catalogue/ui/components/product-media-manager.tsx',
      'src/features/catalogue/ui/components/rich-text-editor.tsx',
      'src/features/ecommerce/ui/cms/banners-manager.tsx',
    ]) {
      const source = read(file);
      expect(source, file).toContain('DEFAULT_MAX_UPLOAD_BYTES');
      expect(source, file).toContain('uploadSizeErrorMessage');
      expect(source, file).not.toMatch(/5 \* 1024 \* 1024/);
    }
  });

  it('.env.example documents the 5 MB default instead of an empty value that becomes zero', () => {
    const env = read('.env.example');
    expect(env).toContain('MAX_UPLOAD_BYTES="5242880"');
    expect(env).not.toContain('MAX_UPLOAD_BYTES=""');
  });

  it('both compose files pass MAX_UPLOAD_BYTES with the 5242880 default', () => {
    for (const file of ['compose.yaml', 'compose.dev.yaml']) {
      expect(read(file), file).toContain('MAX_UPLOAD_BYTES: ${MAX_UPLOAD_BYTES:-5242880}');
    }
  });
});

describe('upload authorization', () => {
  const mockRequireAnyPermission = vi.mocked(requireAnyPermission);

  beforeEach(() => {
    mockRequireAnyPermission.mockResolvedValue({ id: 'user-1', name: 'Tester', isSuperAdmin: false } as never);
  });

  it('allows printing-settings managers to upload the courier brand image (narrow additive permission)', async () => {
    const response = await POST(uploadRequest(jpegFile(1024, 'brand.jpg')));
    expect(response.status).toBe(200);
    const keys = mockRequireAnyPermission.mock.calls.at(-1) ?? [];
    expect(keys).toContain('printing.settings.manage');
    // The existing catalogue permissions are unchanged.
    expect(keys).toContain('products.create');
    expect(keys).toContain('products.media.manage');
    expect(keys).toContain('ecommerce.manage');
  });

  it('still rejects callers without any upload permission and stores nothing', async () => {
    mockRequireAnyPermission.mockRejectedValueOnce(new Error('Forbidden'));
    const response = await POST(uploadRequest(jpegFile(1024, 'brand.jpg')));
    expect(response.status).toBe(403);
    expect(readdirSync(uploadRoot)).toHaveLength(0);
  });
});
