import { describe, expect, it } from 'vitest';

import {
  effectiveMediaBase,
  extensionOf,
  isKeyInsideFolder,
  isSameOrInsideFolder,
  mediaUrlForKey,
  mimeTypeForExtension,
  nextFreeFilename,
  normalizeStorageKey,
  resolveRenameFilename,
  sanitizeFilename,
  sanitizeFolderName,
  sniffContentType,
  splitStorageKey,
  storageKeyFromUrl,
} from '@/features/media/domain/keys';
import { extractManagedUrlsFromHtml, extractManagedUrlsFromJson } from '@/features/media/application/references';

/**
 * Pure media-library rules: provider-independent keys/URLs, sanitization,
 * traversal rejection and content sniffing. These run without a database.
 */

const cfg = { baseMediaUrl: '' };

describe('normalizeStorageKey', () => {
  it('accepts nested keys and strips slashes/backslashes', () => {
    expect(normalizeStorageKey('products/shoes/a.webp')).toBe('products/shoes/a.webp');
    expect(normalizeStorageKey('/products//shoes/')).toBe('products/shoes');
    expect(normalizeStorageKey('products\\shoes\\a.webp')).toBe('products/shoes/a.webp');
    expect(normalizeStorageKey('')).toBe('');
  });

  it('rejects traversal and control characters', () => {
    expect(normalizeStorageKey('../secret.txt')).toBeNull();
    expect(normalizeStorageKey('a/../../b')).toBeNull();
    expect(normalizeStorageKey('a/\u0000b')).toBeNull();
    expect(normalizeStorageKey(`x${'y'.repeat(1100)}`)).toBeNull();
  });
});

describe('mediaUrlForKey / storageKeyFromUrl', () => {
  it('builds canonical URLs under the default base and parses them back', () => {
    const url = mediaUrlForKey('products/My Shoe.webp', cfg);
    expect(url).toBe('/media/products/My%20Shoe.webp');
    expect(storageKeyFromUrl(url, cfg)).toBe('products/My Shoe.webp');
  });

  it('parses legacy upload URLs to the same key space', () => {
    expect(storageKeyFromUrl('/api/uploads/1700000-abc123.jpg', cfg)).toBe('1700000-abc123.jpg');
    expect(storageKeyFromUrl('/api/uploads/products/shoes/a.jpg', cfg)).toBe('products/shoes/a.jpg');
  });

  it('respects a custom absolute base URL', () => {
    const custom = { baseMediaUrl: 'https://cdn.example.com/assets/' };
    expect(effectiveMediaBase(custom)).toBe('https://cdn.example.com/assets');
    expect(mediaUrlForKey('a/b.png', custom)).toBe('https://cdn.example.com/assets/a/b.png');
    expect(storageKeyFromUrl('https://cdn.example.com/assets/a/b.png', custom)).toBe('a/b.png');
  });

  it('ignores external and unsafe URLs', () => {
    expect(storageKeyFromUrl('https://evil.example.com/x.png', cfg)).toBeNull();
    expect(storageKeyFromUrl('javascript:alert(1)', cfg)).toBeNull();
    expect(storageKeyFromUrl('data:image/png;base64,AAA', cfg)).toBeNull();
    expect(storageKeyFromUrl('/media/../secret', cfg)).toBeNull();
    expect(storageKeyFromUrl('', cfg)).toBeNull();
  });
});

describe('sanitizeFilename', () => {
  it('keeps a safe name and single extension', () => {
    expect(sanitizeFilename('My Photo (1).JPG')).toBe('My-Photo-1.jpg');
    expect(sanitizeFilename('../../etc/passwd.png')).toBe('passwd.png');
    expect(sanitizeFilename('shell.php.jpg')).toBe('shell.php.jpg');
  });

  it('rejects unusable names', () => {
    expect(sanitizeFilename('')).toBeNull();
    expect(sanitizeFilename('...')).toBeNull();
    expect(sanitizeFilename('/') ).toBeNull();
  });
});

describe('sanitizeFolderName', () => {
  it('flattens separators and trims dots', () => {
    expect(sanitizeFolderName('my folder')).toBe('my-folder');
    expect(sanitizeFolderName('a/b')).toBe('a-b');
    expect(sanitizeFolderName('..')).toBeNull();
    expect(sanitizeFolderName('  ')).toBeNull();
  });
});

describe('splitStorageKey / containment', () => {
  it('splits folder path and filename', () => {
    expect(splitStorageKey('a/b/c.png')).toEqual({ folderPath: 'a/b', filename: 'c.png' });
    expect(splitStorageKey('c.png')).toEqual({ folderPath: '', filename: 'c.png' });
  });

  it('detects folder containment for move guards', () => {
    expect(isSameOrInsideFolder('a/b', 'a')).toBe(true);
    expect(isSameOrInsideFolder('a', 'a')).toBe(true);
    expect(isSameOrInsideFolder('ab', 'a')).toBe(false);
    expect(isKeyInsideFolder('a/b.png', 'a')).toBe(true);
    expect(isKeyInsideFolder('a.png', 'a')).toBe(false);
  });
});

describe('extensionOf / mimeTypeForExtension / nextFreeFilename', () => {
  it('extracts and maps extensions', () => {
    expect(extensionOf('Photo.JPG')).toBe('jpg');
    expect(extensionOf('noext')).toBe('');
    expect(mimeTypeForExtension('png')).toBe('image/png');
    expect(mimeTypeForExtension('weird')).toBe('application/octet-stream');
  });

  it('dedupes with numeric suffixes', () => {
    const taken = new Set(['a.png', 'a-2.png']);
    expect(nextFreeFilename('a.png', taken)).toBe('a-3.png');
    expect(nextFreeFilename('b.png', taken)).toBe('b.png');
  });
});

describe('sniffContentType', () => {
  const bytes = (arr: number[]) => new Uint8Array(arr);
  it('identifies images by magic bytes', () => {
    expect(sniffContentType(bytes([0xff, 0xd8, 0xff, 0xe0]))?.mimeType).toBe('image/jpeg');
    expect(sniffContentType(bytes([0x89, 0x50, 0x4e, 0x47, 0x0d]))?.mimeType).toBe('image/png');
    expect(sniffContentType(bytes([0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]))?.mimeType).toBe('image/webp');
  });

  it('distinguishes AVIF from MP4 containers', () => {
    const head = new Uint8Array(16);
    Buffer.from(head.buffer, head.byteOffset, head.byteLength).write('ftyp', 4);
    Buffer.from(head.buffer, head.byteOffset, head.byteLength).write('avif', 8);
    expect(sniffContentType(head)?.mimeType).toBe('image/avif');
    Buffer.from(head.buffer, head.byteOffset, head.byteLength).write('isom', 8);
    expect(sniffContentType(head)?.mimeType).toBe('video/mp4');
  });

  it('identifies pdf/zip/audio and rejects unknown content', () => {
    expect(sniffContentType(new TextEncoder().encode('%PDF-'))?.mimeType).toBe('application/pdf');
    expect(sniffContentType(bytes([0x50, 0x4b, 0x03, 0x04]))?.mimeType).toBe('application/zip');
    expect(sniffContentType(bytes([0x49, 0x44, 0x33, 0x03]))?.mimeType).toBe('audio/mpeg');
    expect(sniffContentType(bytes([0x4d, 0x5a, 0x90, 0x00]))).toBeNull();
  });
});

describe('managed URL extraction', () => {
  it('finds library URLs in HTML and ignores external ones', () => {
    const html = '<p><img src="/media/products/a.png"> <a href="https://x.test/b.jpg">x</a> <img src="/api/uploads/old.jpg"></p>';
    expect(extractManagedUrlsFromHtml(html, cfg).sort()).toEqual(['/api/uploads/old.jpg', '/media/products/a.png']);
  });

  it('finds library URLs nested in JSON configuration', () => {
    const json = { logoUrl: '/media/branding/logo.png', deep: [{ u: 'https://ext.test/x.png' }, { u: '/api/uploads/banner.jpg' }] };
    expect(extractManagedUrlsFromJson(json, cfg).sort()).toEqual(['/api/uploads/banner.jpg', '/media/branding/logo.png']);
  });
});

describe('resolveRenameFilename', () => {
  const png = { currentExtension: 'png', currentMimeType: 'image/png' };
  const jpg = { currentExtension: 'jpg', currentMimeType: 'image/jpeg' };

  it('keeps the existing extension when the user omits it', () => {
    expect(resolveRenameFilename({ requested: 'holiday', ...png })).toEqual({ ok: true, filename: 'holiday.png' });
    expect(resolveRenameFilename({ requested: 'holiday.', ...jpg })).toEqual({ ok: true, filename: 'holiday.jpg' });
  });

  it('accepts the same extension and equivalent-extension swaps', () => {
    expect(resolveRenameFilename({ requested: 'photo.jpeg', ...jpg })).toEqual({ ok: true, filename: 'photo.jpeg' });
    expect(resolveRenameFilename({ requested: 'photo.jpg', currentExtension: 'jpeg', currentMimeType: 'image/jpeg' })).toEqual({ ok: true, filename: 'photo.jpg' });
    // Charset-parameterised stored types still recognise equivalents.
    expect(resolveRenameFilename({ requested: 'notes.txt', currentExtension: 'txt', currentMimeType: 'text/plain' })).toEqual({ ok: true, filename: 'notes.txt' });
  });

  it('rejects type-changing extensions', () => {
    expect(resolveRenameFilename({ requested: 'photo.jpg', ...png })).toEqual({ ok: false, reason: 'type-change' });
    expect(resolveRenameFilename({ requested: 'sheet.xlsx', currentExtension: 'docx', currentMimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })).toEqual({ ok: false, reason: 'type-change' });
    expect(resolveRenameFilename({ requested: 'notes.md', currentExtension: 'txt', currentMimeType: 'text/plain' })).toEqual({ ok: false, reason: 'type-change' });
  });

  it('rejects empty, traversal, separator and control-character names', () => {
    for (const bad of ['', '   ', '.', '..', '.hidden.png', 'a/b.png', 'a\\b.png', '../evil.png', 'bad\u0001name.png', 'bad\u007fname.png']) {
      expect(resolveRenameFilename({ requested: bad, ...png }).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it('leaves genuinely extensionless files extensionless', () => {
    expect(resolveRenameFilename({ requested: 'README', currentExtension: '', currentMimeType: 'text/plain' })).toEqual({ ok: true, filename: 'README' });
  });
});
