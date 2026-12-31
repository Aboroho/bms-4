import { describe, expect, it } from 'vitest';
import { buildZipBuffer, crc32Of, extractZipEntry, readZipDirectory, safeArchivePath } from '@/features/media/application/zip';

describe('safeArchivePath', () => {
  it('accepts ordinary relative paths', () => {
    expect(safeArchivePath('docs/report.pdf')).toBe('docs/report.pdf');
    expect(safeArchivePath('a/b/c.txt')).toBe('a/b/c.txt');
    expect(safeArchivePath('photos/2024 trip/img-01.jpg')).toBe('photos/2024 trip/img-01.jpg');
  });

  it('rejects traversal entries', () => {
    expect(safeArchivePath('../escape.txt')).toBeNull();
    expect(safeArchivePath('a/../../escape.txt')).toBeNull();
    expect(safeArchivePath('a/..')).toBeNull();
    expect(safeArchivePath('..\\windows\\evil.exe')).toBeNull();
  });

  it('rejects absolute, drive-letter and special paths', () => {
    expect(safeArchivePath('/etc/passwd')).toBeNull();
    expect(safeArchivePath('C:/windows/system32/evil.exe')).toBeNull();
    expect(safeArchivePath('\\\\server\\share\\evil.exe')).toBeNull();
    expect(safeArchivePath('')).toBeNull();
    expect(safeArchivePath('a//b.txt')).toBeNull();
  });

  it('rejects dot segments and control characters', () => {
    expect(safeArchivePath('./a.txt')).toBeNull();
    expect(safeArchivePath('a/\u0000b')).toBeNull();
    expect(safeArchivePath('a/\u0001b')).toBeNull();
  });
});

function storedZip(entries: Array<{ path: string; content?: Buffer; isDirectory?: boolean }>): Buffer {
  return buildZipBuffer(
    entries.map((e) => ({ path: e.path, content: e.content ?? Buffer.alloc(0), isDirectory: e.isDirectory })),
  );
}

describe('planArchiveExtraction', () => {
  it('keeps directory entries (trailing slash) so hierarchies never flatten', async () => {
    const { planArchiveExtraction } = await import('@/features/media/application/archive');
    const buffer = storedZip([
      { path: 'root/', isDirectory: true },
      { path: 'root/inner/', isDirectory: true },
      { path: 'root/inner/file.txt', content: Buffer.from('x', 'utf8') },
      { path: 'root/empty/', isDirectory: true },
      { path: '../escape.txt', content: Buffer.from('x', 'utf8') },
    ]);
    const plan = await planArchiveExtraction(buffer, 'bundle.zip');
    expect(plan.directories.map((d) => d.relativePath).sort()).toEqual(['root', 'root/empty', 'root/inner']);
    expect(plan.files.map((f) => f.relativePath)).toEqual(['root/inner/file.txt']);
    expect(plan.skipped).toHaveLength(1);
    expect(plan.skipped[0].path).toBe('../escape.txt');
    // A double trailing slash stays unsafe.
    expect(safeArchivePath('root//inner/')).toBeNull();
  });
});

describe('readZipDirectory + extractZipEntry', () => {
  it('round-trips a stored archive (files + empty directory)', () => {
    const buffer = storedZip([
      { path: 'root/', isDirectory: true },
      { path: 'root/hello.txt', content: Buffer.from('hello media', 'utf8') },
      { path: 'root/empty/', isDirectory: true },
    ]);
    const dir = readZipDirectory(buffer);
    expect(dir.entries).toHaveLength(3);
    const file = dir.entries.find((e) => e.path === 'root/hello.txt');
    expect(file).toBeDefined();
    expect(file!.isDirectory).toBe(false);
    const content = extractZipEntry(buffer, file!);
    expect(content.toString('utf8')).toBe('hello media');
    const empty = dir.entries.find((e) => e.path === 'root/empty/');
    expect(empty!.isDirectory).toBe(true);
  });

  it('detects CRC tampering', () => {
    const buffer = storedZip([{ path: 'a.txt', content: Buffer.from('tamper me', 'utf8') }]);
    const dir = readZipDirectory(buffer);
    // Flip one byte of the payload inside the local-header data region.
    const entry = dir.entries[0];
    const dataStart = entry.localHeaderOffset + 30 + entry.path.length;
    const bytes = Uint8Array.from(buffer);
    bytes[dataStart] = bytes[dataStart] ^ 0xff;
    const tampered = Buffer.from(bytes);
    expect(() => extractZipEntry(tampered, entry)).toThrow(/checksum/i);
  });

  it('rejects archives whose entry count lies (declared > real)', () => {
    const buffer = storedZip([{ path: 'a.txt', content: Buffer.from('x') }]);
    // Overwrite the EOCD entry count to claim more entries than exist.
    const eocdOffset = buffer.length - 22;
    const bytes = Uint8Array.from(buffer);
    bytes[eocdOffset + 10] = 9; // totalEntries
    const tampered = Buffer.from(bytes);
    expect(() => readZipDirectory(tampered)).toThrow();
  });

  it('rejects unsupported compression methods', () => {
    const buffer = storedZip([{ path: 'a.txt', content: Buffer.from('x') }]);
    const dir = readZipDirectory(buffer);
    const entry = { ...dir.entries[0], method: 99 };
    expect(() => extractZipEntry(buffer, entry)).toThrow(/unsupported compression/);
  });
});

describe('crc32Of', () => {
  it('matches the standard CRC-32 test vectors', () => {
    expect(crc32Of(Buffer.from('123456789', 'utf8'))).toBe(0xcbf43926);
    expect(crc32Of(Buffer.alloc(0))).toBe(0);
  });
});
