import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, type MediaSettings } from '@/lib/settings';
import { validateUploadContent, formatBytes } from '@/features/media/application/assets';

/**
 * Media upload validation (formerly the env-driven upload-limit suite).
 *
 * Limits now live in Media settings (AppSetting JSON, admin-editable) and
 * are enforced server-side by `validateUploadContent` for every upload
 * path. These tests pin: the settings defaults are safe, exactly-at-limit
 * is accepted, over-limit is rejected with the limit stated, disallowed
 * extensions/MIME types are refused, and content sniffing defeats renamed
 * files.
 */

const settings = (patch: Partial<MediaSettings> = {}): MediaSettings => ({
  ...DEFAULT_SETTINGS.media,
  ...patch,
});

const PNG_HEAD = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
const JPEG_HEAD = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);

function validate(filename: string, head: Uint8Array, sizeBytes: number, s: MediaSettings = settings()) {
  return validateUploadContent({ filename, declaredMimeType: 'application/octet-stream', head, sizeBytes, settings: s });
}

describe('media settings defaults', () => {
  it('default to local storage with a 10 MB limit and a sane allow-list', () => {
    const media = DEFAULT_SETTINGS.media;
    expect(media.provider).toBe('LOCAL');
    expect(media.maxFileSizeBytes).toBe(10 * 1024 * 1024);
    expect(media.allowedExtensions).toContain('png');
    expect(media.allowedMimeTypes).toContain('image/png');
    expect(media.recycleBinRetentionDays).toBeGreaterThan(0);
  });
});

describe('validateUploadContent size enforcement', () => {
  it('accepts a file exactly at the configured limit', () => {
    const limit = settings().maxFileSizeBytes;
    expect(validate('photo.png', PNG_HEAD, limit)).toMatchObject({ mimeType: 'image/png' });
  });

  it('rejects one byte over with a message stating the limit', () => {
    const limit = settings().maxFileSizeBytes;
    expect(() => validate('photo.png', PNG_HEAD, limit + 1)).toThrow(/too large/i);
    expect(() => validate('photo.png', PNG_HEAD, limit + 1)).toThrow(/10 MB/);
  });

  it('honours a smaller configured limit exactly', () => {
    const custom = settings({ maxFileSizeBytes: 1024 * 1024 });
    expect(validate('photo.jpg', JPEG_HEAD, 1024 * 1024, custom)).toMatchObject({ mimeType: 'image/jpeg' });
    expect(() => validate('photo.jpg', JPEG_HEAD, 1024 * 1024 + 1, custom)).toThrow(/1 MB/);
  });
});

describe('validateUploadContent type enforcement', () => {
  it('rejects disallowed extensions even with valid image content', () => {
    expect(() => validate('photo.bmp', PNG_HEAD, 100)).toThrow(/not allowed/i);
    expect(() => validate('shell.php', PNG_HEAD, 100)).toThrow(/not allowed/i);
  });

  it('rejects renamed executables: content must match the extension', () => {
    const exeHead = new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 1]);
    expect(() => validate('photo.png', exeHead, 100)).toThrow(/could not be verified|does not match/i);
  });

  it('rejects content whose sniffed family disagrees with the extension', () => {
    expect(() => validate('photo.jpg', PNG_HEAD, 100)).toThrow(/does not match/i);
  });

  it('accepts jpg and jpeg interchangeably', () => {
    expect(validate('a.jpg', JPEG_HEAD, 10)).toMatchObject({ extension: 'jpg' });
    expect(validate('a.jpeg', JPEG_HEAD, 10)).toMatchObject({ extension: 'jpeg' });
  });

  it('accepts documents by signature (PDF, OOXML zip family)', () => {
    const pdf = new Uint8Array(Buffer.from('%PDF-1.7\n'));
    expect(validate('doc.pdf', pdf, 100)).toMatchObject({ mimeType: 'application/pdf' });
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]);
    expect(validate('sheet.xlsx', zip, 100)).toMatchObject({ extension: 'xlsx' });
    // Since PR #21 a generic .zip archive is uploadable: "zip" and
    // "application/zip" are on the default settings allow-list, so the
    // zip signature (verified by the sniffer, never the client MIME)
    // classifies it as application/zip.
    expect(validate('archive.zip', zip, 100)).toMatchObject({ extension: 'zip', mimeType: 'application/zip' });
  });

  it('still rejects .zip archives when the settings allow-list does not carry them', () => {
    const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]);
    const noZip = settings({
      allowedExtensions: settings().allowedExtensions.filter((ext) => ext !== 'zip'),
      allowedMimeTypes: settings().allowedMimeTypes.filter((mime) => mime !== 'application/zip'),
    });
    expect(() => validate('archive.zip', zip, 100, noZip)).toThrow(/not allowed/i);
  });

  it('accepts text files only when the content really is text', () => {
    expect(validate('notes.txt', new TextEncoder().encode('hello\n'), 6)).toMatchObject({ mimeType: expect.stringContaining('text/plain') });
    expect(() => validate('notes.txt', PNG_HEAD, 12)).toThrow(/does not match/i);
  });
});

describe('formatBytes', () => {
  it('formats limits the way settings messages do', () => {
    expect(formatBytes(10 * 1024 * 1024)).toBe('10 MB');
    expect(formatBytes(1536)).toBe('1536 bytes');
  });
});
