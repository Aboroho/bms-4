import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { LocalStorageProvider } from '@/features/media/infrastructure/local-storage';

async function readAll(stream: AsyncIterable<Buffer>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

/**
 * The local provider against a real temporary directory: folders are real
 * directories, moves/copies are real filesystem operations, and crafted
 * keys/symlinks cannot escape the root.
 */
describe('LocalStorageProvider', () => {
  let root: string;
  let provider: LocalStorageProvider;
  const cleanups: Array<() => Promise<void>> = [];

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-media-'));
    provider = new LocalStorageProvider(root);
  });

  afterEach(async () => {
    await Promise.all(cleanups.splice(0).map((fn) => fn().catch(() => undefined)));
    await fs.rm(root, { recursive: true, force: true });
  });

  it('creates real directories and files', async () => {
    await provider.createFolder('products/shoes');
    expect((await fs.stat(path.join(root, 'products', 'shoes'))).isDirectory()).toBe(true);
    await provider.put('products/shoes/a.png', Buffer.from('png-bytes'), 'image/png');
    expect(await fs.readFile(path.join(root, 'products', 'shoes', 'a.png'), 'utf8')).toBe('png-bytes');
    const head = await provider.head('products/shoes/a.png');
    expect(head?.sizeBytes).toBe(9);
  });

  it('streams whole objects and byte ranges', async () => {
    await provider.put('clip.bin', Buffer.from('0123456789'));
    const whole = await provider.get('clip.bin');
    expect((await readAll(whole.body)).toString()).toBe('0123456789');
    const ranged = await provider.get('clip.bin', { start: 2, end: 5 });
    expect((await readAll(ranged.body)).toString()).toBe('2345');
    expect(ranged).toMatchObject({ start: 2, end: 5, totalSize: 10 });
  });

  it('moves, copies and deletes objects', async () => {
    await provider.put('a.txt', Buffer.from('hello'));
    await provider.copy('a.txt', 'b.txt');
    await provider.move('a.txt', 'c.txt');
    expect(await provider.exists('a.txt')).toBe(false);
    expect((await readAll((await provider.get('c.txt')).body)).toString()).toBe('hello');
    await provider.delete('b.txt');
    expect(await provider.exists('b.txt')).toBe(false);
  });

  it('moves and copies whole folder prefixes', async () => {
    await provider.put('old/sub/one.txt', Buffer.from('1'));
    await provider.put('old/two.txt', Buffer.from('2'));
    await provider.movePrefix('old', 'new');
    expect(await provider.exists('new/sub/one.txt')).toBe(true);
    expect(await provider.exists('old/two.txt')).toBe(false);
    await provider.copyPrefix('new', 'clone');
    expect((await readAll((await provider.get('clone/two.txt')).body)).toString()).toBe('2');
    await provider.removePrefix('new');
    expect(existsSync(path.join(root, 'new'))).toBe(false);
    expect(await provider.exists('clone/sub/one.txt')).toBe(true);
  });

  it('lists objects recursively and excludes the private communications prefix', async () => {
    await provider.put('x/1.txt', Buffer.from('1'));
    await provider.put('communications/messages/m/f.bin', Buffer.from('secret'));
    const all = await provider.listPrefix('');
    expect(all.map((e) => e.key)).toEqual(['x/1.txt']);
    const under = await provider.listPrefix('x');
    expect(under).toHaveLength(1);
  });

  it('refuses traversal and absolute escapes', async () => {
    await expect(provider.put('../evil.txt', Buffer.from('x'))).rejects.toThrow();
    await expect(provider.get('../../etc/passwd')).rejects.toThrow();
    expect(existsSync(path.join(root, '..', 'evil.txt'))).toBe(false);
  });

  it('refuses symlink escapes', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-outside-'));
    try {
      await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
      await fs.symlink(outside, path.join(root, 'linkdir'), 'dir');
      await expect(provider.get('linkdir/secret.txt')).rejects.toThrow(/symlink|escapes/i);
      await expect(provider.put('linkdir/new.txt', Buffer.from('x'))).rejects.toThrow(/symlink|escapes/i);
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('verifies writability', async () => {
    const result = await provider.verify();
    expect(result.ok).toBe(true);
  });

  // --- Root initialization + symlink regressions ---------------------------
  // Filesystem fixtures live only in per-test temp directories; the real
  // configured media root is never touched.

  const makeOutside = async (): Promise<string> => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-outside-'));
    cleanups.push(() => fs.rm(outside, { recursive: true, force: true }));
    await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
    return outside;
  };

  it('uploads when the configured root does not exist yet', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-media-fresh-'));
    cleanups.push(() => fs.rm(base, { recursive: true, force: true }));
    const freshRoot = path.join(base, 'deep', 'media-root');
    const fresh = new LocalStorageProvider(freshRoot);

    const meta = await fresh.put('products/a.png', Buffer.from('png-bytes'), 'image/png');
    expect(meta.sizeBytes).toBe(9);
    expect(await fs.readFile(path.join(freshRoot, 'products', 'a.png'), 'utf8')).toBe('png-bytes');
    expect((await readAll((await fresh.get('products/a.png')).body)).toString()).toBe('png-bytes');
    expect((await fresh.verify()).ok).toBe(true);
  });

  it('uploads when the root exists but nested folders do not', async () => {
    await provider.put('x/y/z/deep.txt', Buffer.from('deep'));
    expect(await fs.readFile(path.join(root, 'x', 'y', 'z', 'deep.txt'), 'utf8')).toBe('deep');
    await provider.createFolder('a/b/c');
    expect((await fs.stat(path.join(root, 'a', 'b', 'c'))).isDirectory()).toBe(true);
  });

  it('treats a symlinked configured root (or a symlinked parent) as the trusted boundary', async () => {
    const base = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-media-linkroot-'));
    cleanups.push(() => fs.rm(base, { recursive: true, force: true }));

    // The configured root itself is a symlink to a real directory.
    const realRoot = path.join(base, 'real-media');
    await fs.mkdir(realRoot);
    const linkRoot = path.join(base, 'link-media');
    await fs.symlink(realRoot, linkRoot, 'dir');
    const viaLink = new LocalStorageProvider(linkRoot);
    await viaLink.put('ok.txt', Buffer.from('ok'));
    expect(await fs.readFile(path.join(realRoot, 'ok.txt'), 'utf8')).toBe('ok');

    // The root sits under a symlinked parent: containment must compare
    // canonical physical paths, not the lexical configured path.
    const realParent = path.join(base, 'real-parent');
    await fs.mkdir(realParent);
    const linkParent = path.join(base, 'link-parent');
    await fs.symlink(realParent, linkParent, 'dir');
    const underLink = new LocalStorageProvider(path.join(linkParent, 'media'));
    await underLink.put('nested/file.txt', Buffer.from('nested'));
    expect(await fs.readFile(path.join(realParent, 'media', 'nested', 'file.txt'), 'utf8')).toBe('nested');
  });

  it('rejects every operation through a symlink that points outside the root', async () => {
    const outside = await makeOutside();
    await fs.symlink(outside, path.join(root, 'linkdir'), 'dir');
    await provider.put('ok.txt', Buffer.from('ok'));

    await expect(provider.get('linkdir/secret.txt')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.put('linkdir/new.txt', Buffer.from('x'))).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.head('linkdir/secret.txt')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.delete('linkdir/secret.txt')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.createFolder('linkdir/sub')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.copy('ok.txt', 'linkdir/copy.txt')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.move('ok.txt', 'linkdir/move.txt')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.removePrefix('linkdir')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.listPrefix('linkdir')).rejects.toThrow(/symlink|escapes/i);

    // Nothing outside was read, written, moved or deleted.
    expect(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
    expect(existsSync(path.join(outside, 'new.txt'))).toBe(false);
    expect(existsSync(path.join(outside, 'sub'))).toBe(false);
    expect(existsSync(path.join(outside, 'copy.txt'))).toBe(false);
    expect(await provider.exists('ok.txt')).toBe(true);
  });

  it('rejects a dangling symlink at the target path without creating the outside file', async () => {
    const outside = await makeOutside();
    const target = path.join(outside, 'missing.txt');
    await fs.symlink(target, path.join(root, 'dangling.txt'));
    await fs.symlink(path.join(outside, 'missing-dir'), path.join(root, 'dangling-dir'), 'dir');

    await expect(provider.put('dangling.txt', Buffer.from('x'))).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.put('dangling-dir/file.txt', Buffer.from('x'))).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.get('dangling.txt')).rejects.toThrow(/symlink|escapes/i);

    expect(existsSync(target)).toBe(false);
    expect(existsSync(path.join(outside, 'missing-dir'))).toBe(false);
  });

  it('rejects copy/move from a source symlink pointing outside', async () => {
    const outside = await makeOutside();
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.txt'));

    await expect(provider.copy('leak.txt', 'copy.txt')).rejects.toThrow(/symlink|escapes/i);
    await expect(provider.move('leak.txt', 'moved.txt')).rejects.toThrow(/symlink|escapes/i);

    expect(existsSync(path.join(root, 'copy.txt'))).toBe(false);
    expect(existsSync(path.join(root, 'moved.txt'))).toBe(false);
    expect((await fs.lstat(path.join(root, 'leak.txt'))).isSymbolicLink()).toBe(true);
    expect(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('recursive prefix deletion unlinks symlinks themselves and never touches outside files', async () => {
    const outside = await makeOutside();
    await provider.put('tree/keep.txt', Buffer.from('keep'));
    await fs.symlink(outside, path.join(root, 'tree', 'escape'), 'dir');
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'tree', 'leak.txt'));

    await provider.removePrefix('tree');

    expect(existsSync(path.join(root, 'tree'))).toBe(false);
    expect(await fs.readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('secret');
  });

  it('listing never exposes files reached through symlinks', async () => {
    const outside = await makeOutside();
    await fs.symlink(outside, path.join(root, 'linkdir'), 'dir');
    await provider.put('visible.txt', Buffer.from('v'));

    const all = await provider.listPrefix('');
    expect(all.map((e) => e.key)).toEqual(['visible.txt']);
  });

  it('prefix copy/move refuse trees containing symlinks before mutating anything', async () => {
    const outside = await makeOutside();
    await provider.put('src/file.txt', Buffer.from('data'));
    await fs.symlink(path.join(outside, 'secret.txt'), path.join(root, 'src', 'bad.txt'));

    await expect(provider.copyPrefix('src', 'dst')).rejects.toThrow(/symlink|escapes/i);
    expect(existsSync(path.join(root, 'dst'))).toBe(false);

    await expect(provider.movePrefix('src', 'dst2')).rejects.toThrow(/symlink|escapes/i);
    expect(existsSync(path.join(root, 'dst2'))).toBe(false);
    expect(await provider.exists('src/file.txt')).toBe(true);
  });
});
