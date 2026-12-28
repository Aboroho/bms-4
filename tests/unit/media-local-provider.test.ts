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

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-media-'));
    provider = new LocalStorageProvider(root);
  });

  afterEach(async () => {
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
});
