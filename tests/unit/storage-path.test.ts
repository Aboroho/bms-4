import { afterEach, describe, expect, it } from 'vitest';
import { resolveUpload } from '@/lib/storage';

const originalUploadDir = process.env.UPLOAD_DIR;
afterEach(() => {
  if (originalUploadDir === undefined) delete process.env.UPLOAD_DIR;
  else process.env.UPLOAD_DIR = originalUploadDir;
});

describe('uploaded-file path containment', () => {
  it('allows a file below the upload root', () => {
    process.env.UPLOAD_DIR = '/tmp/bms-upload-root/uploads';
    expect(resolveUpload('product/photo.webp')).toBe('/tmp/bms-upload-root/uploads/product/photo.webp');
  });

  it('rejects traversal to parents, absolute paths, and similarly prefixed sibling directories', () => {
    process.env.UPLOAD_DIR = '/tmp/bms-upload-root/uploads';
    expect(resolveUpload('../private/secret.txt')).toBeNull();
    expect(resolveUpload('../uploads-backup/secret.txt')).toBeNull();
    expect(resolveUpload('/etc/passwd')).toBeNull();
    expect(resolveUpload('.')).toBeNull();
  });
});
