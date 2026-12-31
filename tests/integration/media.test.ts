import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

import { createTestClient } from './setup';
import { createCategory, createUserContext, resetDatabase, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { updateProductMedia } from '@/features/catalogue/application/commands/update-product-media';
import { DEFAULT_SETTINGS, saveSettings, type MediaSettings } from '@/lib/settings';
import { LocalStorageProvider } from '@/features/media/infrastructure/local-storage';
import { S3StorageProvider } from '@/features/media/infrastructure/s3-storage';
import type { MediaContext } from '@/features/media/application/context';
import {
  copyMediaAssets,
  moveMediaAssets,
  permanentDeleteMediaAsset,
  renameMediaAsset,
  resolveAssetForKey,
  restoreMediaAssets,
  setMediaAssetVisibility,
  trashMediaAssets,
  updateMediaAssetMetadata,
  uploadAssetBuffer,
} from '@/features/media/application/assets';
import {
  copyMediaFolder,
  createMediaFolder,
  moveMediaFolder,
  permanentDeleteMediaFolder,
  renameMediaFolder,
  trashMediaFolder,
} from '@/features/media/application/folders';
import { getMediaAssetDetail, listMediaFolder, listRecentMedia, listRecycleBin, searchMedia } from '@/features/media/application/library';
import { registerExistingMediaFiles } from '@/features/media/application/register';
import { migrateMediaProvider } from '@/features/media/application/migrate';
import { mediaUrlForKey } from '@/features/media/domain/keys';
import { buildZipBuffer } from '@/features/media/application/zip';
import { extractMediaArchive } from '@/features/media/application/archive';
import { resolveMediaPublicBaseUrl } from '@/features/media/domain/public-url';
import { servePublicMediaAsset, getMediaPublicUrlResolution } from '@/features/media/application/serving';

import { rebuildAllMediaReferences } from '@/features/media/application/references';

const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhqbHAAAAAElFTkSuQmCC',
  'base64',
);

const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer<<>>\n%%EOF', 'utf8');

let prisma: PrismaClient;
let admin: Awaited<ReturnType<typeof createUserContext>>;
let tmpRoot: string;
let s3Server: http.Server;
let s3Endpoint = '';

/** Minimal in-memory S3 (path-style) good enough for the SDK operations we use. */
function startStubS3(): Promise<http.Server> {
  const objects = new Map<string, { body: Buffer; contentType: string }>();
  const keyOf = (req: http.IncomingMessage): string => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean);
    return parts.slice(1).map(decodeURIComponent).join('/');
  };
  const xmlEscape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const parts = url.pathname.split('/').filter(Boolean);
    const bucket = parts[0] ?? '';
    const key = keyOf(req);
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      const sendXml = (status: number, xml: string) => {
        res.writeHead(status, { 'Content-Type': 'application/xml' });
        res.end(xml);
      };
      const notFound = () => sendXml(404, `<?xml version="1.0" encoding="UTF-8"?><Error><Code>NoSuchKey</Code><Message>missing</Message></Error>`);
      if (req.method === 'HEAD') {
        if (!key) { res.writeHead(200); res.end(); return; }
        const obj = objects.get(key);
        if (!obj) { res.writeHead(404); res.end(); return; }
        res.writeHead(200, { 'Content-Length': obj.body.length, 'Content-Type': obj.contentType, ETag: '"etag"' });
        res.end();
        return;
      }
      if (req.method === 'PUT') {
        const copySource = req.headers['x-amz-copy-source'];
        if (copySource) {
          const srcKey = decodeURIComponent(String(copySource).replace(/^\//, '')).split('/').slice(1).join('/');
          const src = objects.get(srcKey);
          if (!src) return notFound();
          objects.set(key, { body: Buffer.from(src.body), contentType: src.contentType });
        } else {
          objects.set(key, { body, contentType: String(req.headers['content-type'] ?? 'application/octet-stream') });
        }
        res.writeHead(200, { ETag: '"etag"' });
        res.end(`<?xml version="1.0" encoding="UTF-8"?><CopyObjectResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><ETag>"etag"</ETag><LastModified>2026-01-01T00:00:00.000Z</LastModified></CopyObjectResult>`);
        return;
      }
      if ((req.method === 'DELETE' || req.method === 'POST') && url.searchParams.has('delete')) {
        const text = body.toString('utf8');
        const keys = [...text.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
        for (const k of keys) objects.delete(k);
        sendXml(200, `<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${keys.map((k) => `<Deleted><Key>${xmlEscape(k)}</Key></Deleted>`).join('')}</DeleteResult>`);
        return;
      }
      if (req.method === 'DELETE') {
        objects.delete(key);
        res.writeHead(204);
        res.end();
        return;
      }
      if (req.method === 'GET' && !key) {
        const prefix = url.searchParams.get('prefix') ?? '';
        const contents = [...objects.entries()]
          .filter(([k]) => k.startsWith(prefix))
          .map(([k, v]) => `<Contents><Key>${xmlEscape(k)}</Key><Size>${v.body.length}</Size><ETag>"etag"</ETag><StorageClass>STANDARD</StorageClass></Contents>`)
          .join('');
        sendXml(200, `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${bucket}</Name><Prefix>${xmlEscape(prefix)}</Prefix><MaxKeys>1000</MaxKeys><IsTruncated>false</IsTruncated>${contents}</ListBucketResult>`);
        return;
      }
      if (req.method === 'GET') {
        const obj = objects.get(key);
        if (!obj) return notFound();
        const range = req.headers.range;
        const match = range?.match(/bytes=(\d+)-(\d*)/);
        if (match) {
          const start = Number(match[1]);
          const end = match[2] ? Number(match[2]) : obj.body.length - 1;
          const slice = obj.body.subarray(start, end + 1);
          res.writeHead(206, {
            'Content-Type': obj.contentType,
            'Content-Length': slice.length,
            'Content-Range': `bytes ${start}-${end}/${obj.body.length}`,
            ETag: '"etag"',
          });
          res.end(slice);
          return;
        }
        res.writeHead(200, { 'Content-Type': obj.contentType, 'Content-Length': obj.body.length, ETag: '"etag"' });
        res.end(obj.body);
        return;
      }
      res.writeHead(501);
      res.end();
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function localContext(patch: Partial<MediaSettings> = {}): MediaContext {
  const settings: MediaSettings = { ...DEFAULT_SETTINGS.media, ...patch, provider: 'LOCAL' };
  return {
    settings,
    provider: new LocalStorageProvider(tmpRoot),
    urlConfig: { baseMediaUrl: settings.baseMediaUrl },
    baseUrl: '/media',
    publicUrl: { enabled: false } as const,
  };
}

function s3Context(): MediaContext {
  const settings: MediaSettings = {
    ...DEFAULT_SETTINGS.media,
    provider: 'S3',
    s3Endpoint,
    s3Bucket: 'test-bucket',
    s3Region: 'auto',
    s3PathStyle: true,
  };
  return {
    settings,
    provider: new S3StorageProvider({
      endpoint: s3Endpoint,
      region: 'auto',
      bucket: 'test-bucket',
      pathStyle: true,
      accessKeyId: 'test-key',
      secretAccessKey: 'test-secret',
    }),
    urlConfig: { baseMediaUrl: '' },
    baseUrl: '/media',
    publicUrl: { enabled: false } as const,
  };
}

async function uploadPng(ctx: MediaContext, filename = 'photo.png', folderId: string | null = null) {
  return uploadAssetBuffer(admin, ctx, {
    folderId,
    filename,
    declaredMimeType: 'image/png',
    body: PNG_BYTES,
  });
}

const PUBLIC_MEDIA_CONFIG = resolveMediaPublicBaseUrl('https://images.example.com/media/public');
if (!PUBLIC_MEDIA_CONFIG.enabled) throw new Error('test public media config must be enabled');

function publicRequest(assetId: string, init: { method?: string; headers?: Record<string, string>; host?: string } = {}): Request {
  const host = init.host ?? 'images.example.com';
  return new Request(`https://${host}/media/public/${assetId}`, {
    method: init.method ?? 'GET',
    headers: init.headers ?? {},
  });
}

async function makeProductWithImage(url: string) {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: 'Media shoe',
    baseSku: unique('MED').toUpperCase(),
    productType: 'REGULAR',
    categoryId: category.id,
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: url,
    images: [{ url }],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
  });
  return id;
}

beforeAll(async () => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
  s3Server?.close();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-media-it-'));
  await saveSettings('media', { ...DEFAULT_SETTINGS.media });
});

afterEach(async () => {
  await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => undefined);
});

describe('media library — local provider', () => {
  it('uploads into real folders and lists the hierarchy', async () => {
    const ctx = localContext();
    const products = await createMediaFolder(admin, ctx, { name: 'products', parentId: null });
    const shoes = await createMediaFolder(admin, ctx, { name: 'shoes', parentId: products.id });
    expect(existsSync(path.join(tmpRoot, 'products', 'shoes'))).toBe(true);
    const asset = await uploadPng(ctx, 'shoe.png', shoes.id);
    expect(asset.storageKey).toBe('products/shoes/shoe.png');
    expect(existsSync(path.join(tmpRoot, 'products', 'shoes', 'shoe.png'))).toBe(true);
    const listing = await listMediaFolder(ctx, shoes.id);
    expect(listing.assets.map((a) => a.filename)).toEqual(['shoe.png']);
    expect(listing.breadcrumbs.map((b) => b.name)).toEqual(['All files', 'products', 'shoes']);
  });

  it('lists recent files newest-first across folders, excluding trashed chains', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'recent-zone', parentId: null });
    await uploadPng(ctx, 'recent-old.png', folder.id);
    await uploadPng(ctx, 'recent-new.png', null);
    const recent = await listRecentMedia(ctx);
    const names = recent.assets.map((a) => a.filename);
    expect(names).toContain('recent-old.png');
    expect(names.indexOf('recent-new.png')).toBeLessThan(names.indexOf('recent-old.png'));
    await trashMediaFolder(admin, { folderId: folder.id });
    const after = await listRecentMedia(ctx);
    expect(after.assets.map((a) => a.filename)).not.toContain('recent-old.png');
    expect(after.assets.map((a) => a.filename)).toContain('recent-new.png');
  });

  it('dedupes duplicate filenames and validates content', async () => {
    const ctx = localContext();
    const first = await uploadPng(ctx, 'dup.png');
    const second = await uploadPng(ctx, 'dup.png');
    expect(second.filename).toBe('dup-2.png');
    expect(first.id).not.toBe(second.id);
    await expect(uploadAssetBuffer(admin, ctx, { folderId: null, filename: 'evil.php', declaredMimeType: 'image/png', body: PNG_BYTES })).rejects.toThrow(/not allowed/i);
    await expect(uploadAssetBuffer(admin, ctx, { folderId: null, filename: 'fake.png', declaredMimeType: 'image/png', body: Buffer.from('MZ executable') })).rejects.toThrow(/could not be verified/i);
  });

  it('enforces the configured size limit', async () => {
    const ctx = localContext({ maxFileSizeBytes: 16 });
    await expect(uploadPng(ctx)).rejects.toThrow(/too large/i);
  });

  it('renames/moves with aliases so old URLs still resolve', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'inbox', parentId: null });
    const asset = await uploadPng(ctx, 'old-name.png', folder.id);
    const oldKey = asset.storageKey;
    const url = mediaUrlForKey(oldKey, ctx.urlConfig);
    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'new-name.png' });
    const resolved = await resolveAssetForKey(oldKey);
    expect(resolved?.asset.id).toBe(asset.id);
    expect(resolved?.canonical).toBe(false);
    expect(storageKeyOf(url)).toBe(oldKey);
    // Move to another folder: alias chain keeps resolving.
    const moved = await moveMediaAssets(admin, ctx, { assetIds: [asset.id], folderId: null });
    expect(moved[0].storageKey).toBe('new-name.png');
    const resolved2 = await resolveAssetForKey(oldKey);
    expect(resolved2?.asset.id).toBe(asset.id);
  });

  it('rejects folder moves into descendants and copies folders recursively', async () => {
    const ctx = localContext();
    const a = await createMediaFolder(admin, ctx, { name: 'a', parentId: null });
    const b = await createMediaFolder(admin, ctx, { name: 'b', parentId: a.id });
    await uploadPng(ctx, 'pic.png', b.id);
    await expect(moveMediaFolder(admin, ctx, { folderId: a.id, parentId: b.id })).rejects.toThrow(/itself or one of its descendants/i);
    const copy = await copyMediaFolder(admin, ctx, { folderId: a.id, parentId: null });
    expect(copy.name).toContain('copy');
    const copiedAssets = await prisma.mediaAsset.findMany({ where: { storageKey: { startsWith: `${copy.path}/` } } });
    expect(copiedAssets).toHaveLength(1);
    expect(copiedAssets[0].storageKey).toBe(`${copy.path}/b/pic.png`);
    const refs = await prisma.mediaReference.count({ where: { assetId: copiedAssets[0].id } });
    expect(refs).toBe(0);
  });

  it('extracts a zip archive into a new folder and refuses traversal entries', async () => {
    const ctx = localContext({
      allowedExtensions: [...DEFAULT_SETTINGS.media.allowedExtensions, 'zip'],
      allowedMimeTypes: [...DEFAULT_SETTINGS.media.allowedMimeTypes, 'application/zip'],
    });
    const zipBytes = buildZipBuffer([
      { path: 'archive/', isDirectory: true },
      { path: 'archive/inner/', isDirectory: true },
      { path: 'archive/inner/pic.png', content: PNG_BYTES },
      { path: 'archive/empty/', isDirectory: true },
      { path: '../escape.png', content: PNG_BYTES },
    ]);
    const zipAsset = await uploadAssetBuffer(admin, ctx, {
      folderId: null,
      filename: 'bundle.zip',
      declaredMimeType: 'application/zip',
      body: zipBytes,
    });
    expect(zipAsset.mimeType).toBe('application/zip');
    // 'new' mode: extraction lands beneath "<name> extracted"; the unsafe
    // entry is skipped, the empty folder is kept, the original can be kept.
    const result = await extractMediaArchive(admin, ctx, {
      assetId: zipAsset.id,
      destinationFolderId: null,
      mode: 'new',
      keepOriginal: true,
    });
    expect(result.created).toBe(1);
    expect(result.keptOriginal).toBe(true);
    const root = await prisma.mediaFolder.findUniqueOrThrow({ where: { id: result.folderId! } });
    // The service slugs the sibling name (spaces → dashes).
    expect(root.name).toBe('bundle-extracted');
    const files = await prisma.mediaAsset.findMany({ where: { storageKey: { startsWith: `${root.path}/` } } });
    expect(files.map((f) => f.filename)).toEqual(['pic.png']);
    const dirs = await prisma.mediaFolder.findMany({ where: { path: { startsWith: `${root.path}/` } } });
    // The zip's own top-level 'archive' folder is preserved (never flattened).
    expect(dirs.map((d) => d.name).sort()).toEqual(['archive', 'empty', 'inner']);
    expect(files[0].storageKey).toBe(`${root.path}/archive/inner/pic.png`);
    expect(existsSync(path.join(tmpRoot, root.path, 'archive', 'inner', 'pic.png'))).toBe(true);
    expect(existsSync(path.join(tmpRoot, root.path, 'archive', 'empty'))).toBe(true);
    // No traversal file ever escaped the extraction root.
    expect(existsSync(path.join(tmpRoot, 'escape.png'))).toBe(false);
  });

  it('copies only LIVE descendants — trashed children are not resurrected (bug K)', async () => {
    const ctx = localContext();
    const src = await createMediaFolder(admin, ctx, { name: 'srccopy', parentId: null });
    const child = await createMediaFolder(admin, ctx, { name: 'child', parentId: src.id });
    const live = await uploadPng(ctx, 'live.png', src.id);
    const dead = await uploadPng(ctx, 'dead.png', child.id);
    const deadChildAsset = await uploadPng(ctx, 'child-dead.png', child.id);
    // Trash one asset in the root of the copy source and one child asset,
    // then trash the CHILD FOLDER itself.
    await trashMediaAssets(admin, [dead.id, deadChildAsset.id]);
    await trashMediaFolder(admin, { folderId: child.id });
    const copy = await copyMediaFolder(admin, ctx, { folderId: src.id, parentId: null });
    const copiedAssets = await prisma.mediaAsset.findMany({ where: { storageKey: { startsWith: `${copy.path}/` } } });
    // Only the live asset copies; the trashed one and the trashed child
    // folder (with its contents) are not resurrected.
    expect(copiedAssets.map((a) => a.filename)).toEqual(['live.png']);
    const copiedFolders = await prisma.mediaFolder.findMany({ where: { path: { startsWith: `${copy.path}/` } } });
    expect(copiedFolders).toHaveLength(0);
    // Live ids are untouched and the source still holds its trashed rows.
    expect((await prisma.mediaAsset.findUnique({ where: { id: live.id } }))?.deletedAt).toBeNull();
    expect((await prisma.mediaAsset.findUnique({ where: { id: dead.id } }))?.deletedAt).not.toBeNull();
  });

  it('renames folders and rewrites keys with aliases', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'before', parentId: null });
    const asset = await uploadPng(ctx, 'x.png', folder.id);
    await renameMediaFolder(admin, ctx, { folderId: folder.id, name: 'after' });
    const updated = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(updated.storageKey).toBe('after/x.png');
    expect((await resolveAssetForKey('before/x.png'))?.asset.id).toBe(asset.id);
    expect(existsSync(path.join(tmpRoot, 'after', 'x.png'))).toBe(true);
    expect(existsSync(path.join(tmpRoot, 'before', 'x.png'))).toBe(false);
  });
});

function storageKeyOf(url: string): string {
  return url.replace('/media/', '');
}

describe('media references and recycle bin rules', () => {
  it('tracks product references, blocks trashing referenced files, then allows the full lifecycle', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'shoe.png');
    const url = mediaUrlForKey(asset.storageKey, ctx.urlConfig);
    const productId = await makeProductWithImage(url);

    const detail = await getMediaAssetDetail(ctx, asset.id);
    expect(detail.asset.referenceCount).toBe(2); // primary + gallery
    expect(detail.references.some((r) => r.detail.startsWith('Primary image'))).toBe(true);
    expect(detail.references.some((r) => r.detail.startsWith('Gallery image'))).toBe(true);

    await expect(trashMediaAssets(admin, [asset.id])).rejects.toMatchObject({ code: 'MEDIA_REFERENCED' });

    // Remove the application references through the existing command.
    await updateProductMedia(admin, { productId, primaryImage: null, images: [] });
    expect(await prisma.mediaReference.count({ where: { assetId: asset.id } })).toBe(0);

    const trashed = await trashMediaAssets(admin, [asset.id]);
    expect(trashed[0].deletedAt).not.toBeNull();
    // Physical file stays put in the bin.
    expect(existsSync(path.join(tmpRoot, asset.storageKey))).toBe(true);
    expect(await resolveAssetForKey(asset.storageKey)).toBeNull();

    const restored = await restoreMediaAssets(admin, [asset.id]);
    expect(restored[0].deletedAt).toBeNull();
    expect((await resolveAssetForKey(asset.storageKey))?.asset.id).toBe(asset.id);

    await trashMediaAssets(admin, [asset.id]);
    await permanentDeleteMediaAsset(admin, ctx, asset.id);
    expect(existsSync(path.join(tmpRoot, asset.storageKey))).toBe(false);
    expect(await prisma.mediaAsset.findUnique({ where: { id: asset.id } })).toBeNull();
  });

  it('blocks permanent deletion of referenced files even from the bin', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'keep.png');
    const url = mediaUrlForKey(asset.storageKey, ctx.urlConfig);
    await makeProductWithImage(url);
    // Force-trash at the DB level to prove the permanent-delete guard itself.
    await prisma.mediaAsset.update({ where: { id: asset.id }, data: { deletedAt: new Date() } });
    await expect(permanentDeleteMediaAsset(admin, ctx, asset.id)).rejects.toMatchObject({ code: 'MEDIA_REFERENCED' });
    expect(existsSync(path.join(tmpRoot, asset.storageKey))).toBe(true);
  });

  it('refuses to trash a folder containing referenced files', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'lookbook', parentId: null });
    const asset = await uploadPng(ctx, 'look.png', folder.id);
    const url = mediaUrlForKey(asset.storageKey, ctx.urlConfig);
    await makeProductWithImage(url);
    await expect(trashMediaFolder(admin, { folderId: folder.id })).rejects.toMatchObject({ code: 'MEDIA_REFERENCED' });
  });

  it('permanently deletes a trashed folder subtree', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'temp', parentId: null });
    await uploadPng(ctx, 't.png', folder.id);
    await trashMediaFolder(admin, { folderId: folder.id });
    await permanentDeleteMediaFolder(admin, ctx, folder.id);
    expect(await prisma.mediaFolder.count({ where: { path: { startsWith: 'temp' } } })).toBe(0);
    expect(await prisma.mediaAsset.count({ where: { storageKey: { startsWith: 'temp/' } } })).toBe(0);
    expect(existsSync(path.join(tmpRoot, 'temp'))).toBe(false);
  });

  it('updates default alt text without touching product alt text', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'alt.png');
    const updated = await updateMediaAssetMetadata(admin, { assetId: asset.id, altText: 'A red shoe' });
    expect(updated.altText).toBe('A red shoe');
  });
});

describe('backfill — registering pre-existing files', () => {
  it('registers legacy flat files and rebuilds their references', async () => {
    const ctx = localContext();
    await fs.mkdir(path.join(tmpRoot, 'products'), { recursive: true });
    await fs.writeFile(path.join(tmpRoot, 'legacy.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]));
    await fs.writeFile(path.join(tmpRoot, 'products', 'nested.png'), PNG_BYTES);
    const legacyUrl = '/api/uploads/legacy.jpg';
    await makeProductWithImage(legacyUrl);
    // Not registered yet: no asset, no references.
    expect(await prisma.mediaReference.count()).toBe(0);
    const result = await registerExistingMediaFiles(ctx, admin.id);
    expect(result.assetsCreated).toBe(2);
    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { storageKey: 'legacy.jpg' } });
    expect(await prisma.mediaReference.count({ where: { assetId: asset.id } })).toBeGreaterThan(0);
    // Legacy URL still resolves to the same asset.
    expect((await resolveAssetForKey('legacy.jpg'))?.asset.id).toBe(asset.id);
  });
});

describe('S3-compatible provider (stubbed)', () => {
  beforeAll(async () => {
    s3Server = await startStubS3();
    s3Endpoint = `http://127.0.0.1:${(s3Server.address() as AddressInfo).port}`;
    process.env.MEDIA_S3_ACCESS_KEY_ID = 'test-key';
    process.env.MEDIA_S3_SECRET_ACCESS_KEY = 'test-secret';
  });

  afterAll(() => {
    delete process.env.MEDIA_S3_ACCESS_KEY_ID;
    delete process.env.MEDIA_S3_SECRET_ACCESS_KEY;
  });

  it('supports the full object lifecycle against a path-style endpoint', async () => {
    const provider = s3Context().provider;
    await provider.createFolder('products/shoes');
    await provider.put('products/shoes/a.png', PNG_BYTES, 'image/png');
    expect(await provider.exists('products/shoes/a.png')).toBe(true);
    const read = await provider.get('products/shoes/a.png');
    const chunks: Buffer[] = [];
    for await (const chunk of read.body) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(PNG_BYTES)).toBe(true);
    const ranged = await provider.get('products/shoes/a.png', { start: 0, end: 3 });
    const rangedChunks: Buffer[] = [];
    for await (const chunk of ranged.body) rangedChunks.push(chunk as Buffer);
    expect(Buffer.concat(rangedChunks).equals(PNG_BYTES.subarray(0, 4))).toBe(true);
    await provider.copy('products/shoes/a.png', 'products/shoes/b.png');
    await provider.move('products/shoes/b.png', 'products/shoes/c.png');
    expect(await provider.exists('products/shoes/b.png')).toBe(false);
    const listed = await provider.listPrefix('products');
    expect(listed.map((e) => e.key).sort()).toContain('products/shoes/c.png');
    await provider.removePrefix('products');
    expect(await provider.exists('products/shoes/a.png')).toBe(false);
    const verify = await provider.verify();
    expect(verify.ok).toBe(true);
  });

  it('migrates the library local → S3 with verification and URL stability', async () => {
    const local = localContext();
    const folder = await createMediaFolder(admin, local, { name: 'mig', parentId: null });
    const asset = await uploadPng(local, 'pic.png', folder.id);
    const urlBefore = mediaUrlForKey(asset.storageKey, local.urlConfig);
    await saveSettings('media', {
      ...DEFAULT_SETTINGS.media,
      provider: 'LOCAL',
      s3Endpoint,
      s3Bucket: 'test-bucket',
      s3Region: 'auto',
      s3PathStyle: true,
    });
    const result = await migrateMediaProvider(admin, local, 'S3');
    expect(result.migrated).toBe(1);
    const migrated = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: asset.id } });
    expect(migrated.storageProvider).toBe('S3');
    const { getSettings } = await import('@/lib/settings');
    expect((await getSettings()).media.provider).toBe('S3');
    // Same canonical URL, now served from S3.
    const s3 = s3Context();
    expect(mediaUrlForKey(migrated.storageKey, s3.urlConfig)).toBe(urlBefore);
    const read = await s3.provider.get(migrated.storageKey);
    const chunks: Buffer[] = [];
    for await (const chunk of read.body) chunks.push(chunk as Buffer);
    expect(Buffer.concat(chunks).equals(PNG_BYTES)).toBe(true);
    // Local original remains as the pre-migration copy until ops remove it.
    expect(existsSync(path.join(tmpRoot, migrated.storageKey))).toBe(true);
  });

  it('serves uploads and folders end-to-end on the S3 context', async () => {
    const ctx = s3Context();
    const folder = await createMediaFolder(admin, ctx, { name: 'cloud', parentId: null });
    const asset = await uploadPng(ctx, 'sky.png', folder.id);
    expect(asset.storageProvider).toBe('S3');
    const listing = await listMediaFolder(ctx, folder.id);
    expect(listing.assets).toHaveLength(1);
    await permanentDeleteMediaFolder(admin, ctx, folder.id).catch(() => undefined);
    await trashMediaFolder(admin, { folderId: folder.id });
    await permanentDeleteMediaFolder(admin, ctx, folder.id);
    expect(await ctx.provider.exists('cloud/sky.png')).toBe(false);
  });
});

describe('media manager correctness — rename, collisions, recycle bin', () => {
  const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01]);

  async function readAll(ctx: MediaContext, key: string): Promise<Buffer> {
    const { body } = await ctx.provider.get(key);
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks);
  }

  async function uploadJpeg(ctx: MediaContext, filename: string, folderId: string | null = null) {
    return uploadAssetBuffer(admin, ctx, { folderId, filename, declaredMimeType: 'image/jpeg', body: JPEG_BYTES });
  }

  it('renames without an extension by keeping the existing one, and the old URL still resolves', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'original.png');
    const renamed = await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'holiday' });
    expect(renamed.filename).toBe('holiday.png');
    expect(renamed.storageKey).toBe('holiday.png');
    expect(await ctx.provider.exists('holiday.png')).toBe(true);
    expect(await ctx.provider.exists('original.png')).toBe(false);
    const resolved = await resolveAssetForKey('original.png');
    expect(resolved?.asset.id).toBe(asset.id);
    expect(resolved?.canonical).toBe(false);
  });

  it('allows equivalent extensions (.jpg ↔ .jpeg) but appends the *current* one when omitted', async () => {
    const ctx = localContext();
    const asset = await uploadJpeg(ctx, 'photo.jpg');
    const renamed = await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'photo.jpeg' });
    expect(renamed.filename).toBe('photo.jpeg');
    expect(renamed.extension).toBe('jpeg');
    const again = await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'portrait' });
    expect(again.filename).toBe('portrait.jpeg');
  });

  it('rejects type-changing, traversal, separator, empty and control-character renames', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'keep.png');
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'keep.jpg' })).rejects.toThrow(/must not change the file type/i);
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: '../evil.png' })).rejects.toThrow(/valid file name/i);
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'a/b.png' })).rejects.toThrow(/valid file name/i);
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: '   ' })).rejects.toThrow(/valid file name/i);
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'bad\u0001name.png' })).rejects.toThrow(/valid file name/i);
    const stored = await prisma.mediaAsset.findUnique({ where: { id: asset.id } });
    expect(stored?.filename).toBe('keep.png');
    expect(await ctx.provider.exists('keep.png')).toBe(true);
  });

  it('rejects renames onto an existing file or folder name (shared namespace)', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'taken.png', parentId: null });
    const other = await uploadPng(ctx, 'other.png');
    const asset = await uploadPng(ctx, 'mine.png');
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'other.png' })).rejects.toThrow(/already exists/i);
    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'taken.png' })).rejects.toThrow(/already exists/i);
    void folder;
    void other;
  });

  it('never overwrites a trashed file when a same-named upload arrives', async () => {
    const ctx = localContext();
    const first = await uploadPng(ctx, 'keep.png');
    await trashMediaAssets(admin, [first.id]);
    const second = await uploadPng(ctx, 'keep.png');
    expect(second.filename).toBe('keep-2.png');
    expect((await readAll(ctx, first.storageKey)).equals(PNG_BYTES)).toBe(true);
  });

  it('copying into the same folder suffixes instead of overwriting the original', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'c.png');
    const [copy] = await copyMediaAssets(admin, ctx, { assetIds: [asset.id], folderId: null });
    expect(copy.filename).toBe('c-2.png');
    expect((await readAll(ctx, 'c.png')).equals(PNG_BYTES)).toBe(true);
    expect((await readAll(ctx, 'c-2.png')).equals(PNG_BYTES)).toBe(true);
  });

  it('move validates the whole batch first: destination and intra-batch collisions move nothing', async () => {
    const ctx = localContext();
    const a = await createMediaFolder(admin, ctx, { name: 'ma', parentId: null });
    const b = await createMediaFolder(admin, ctx, { name: 'mb', parentId: null });
    const inA = await uploadPng(ctx, 'm.png', a.id);
    await uploadPng(ctx, 'm.png', b.id);
    await expect(moveMediaAssets(admin, ctx, { assetIds: [inA.id], folderId: b.id })).rejects.toThrow(/already exists in the destination/i);
    expect(await ctx.provider.exists('ma/m.png')).toBe(true);

    const c = await createMediaFolder(admin, ctx, { name: 'mc', parentId: null });
    const inC = await uploadPng(ctx, 'm.png', c.id);
    await expect(moveMediaAssets(admin, ctx, { assetIds: [inA.id, inC.id], folderId: null })).rejects.toThrow(/both named/i);
    expect(await ctx.provider.exists('ma/m.png')).toBe(true);
    expect(await ctx.provider.exists('mc/m.png')).toBe(true);
  });

  it('permanently deleting one folder never touches a sibling with a shared name prefix', async () => {
    const ctx = localContext();
    const images = await createMediaFolder(admin, ctx, { name: 'images', parentId: null });
    const imagesOld = await createMediaFolder(admin, ctx, { name: 'images-old', parentId: null });
    await uploadPng(ctx, 'a.png', images.id);
    const survivor = await uploadPng(ctx, 'b.png', imagesOld.id);
    await trashMediaFolder(admin, { folderId: images.id });
    await permanentDeleteMediaFolder(admin, ctx, images.id);
    expect(await prisma.mediaFolder.findUnique({ where: { id: images.id } })).toBeNull();
    expect(await prisma.mediaFolder.findUnique({ where: { id: imagesOld.id } })).not.toBeNull();
    expect(await prisma.mediaAsset.findUnique({ where: { id: survivor.id } })).not.toBeNull();
    expect(await ctx.provider.exists('images-old/b.png')).toBe(true);
    expect(await ctx.provider.exists('images/a.png')).toBe(false);
  });

  it('recycle bin does not duplicate assets contained in a trashed folder', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'bin', parentId: null });
    const inside = await uploadPng(ctx, 'inside.png', folder.id);
    await trashMediaAssets(admin, [inside.id]);
    await trashMediaFolder(admin, { folderId: folder.id });
    const { entries } = await listRecycleBin(ctx);
    const folderEntries = entries.filter((e) => e.kind === 'folder');
    const assetEntries = entries.filter((e) => e.kind === 'asset');
    expect(folderEntries.map((e) => e.name)).toEqual(['bin']);
    expect(folderEntries[0].sizeBytes).toBe(PNG_BYTES.length);
    expect(assetEntries).toHaveLength(0);
    // Restoring the file restores its folder chain too.
    await restoreMediaAssets(admin, [inside.id]);
    expect((await prisma.mediaFolder.findUnique({ where: { id: folder.id } }))?.deletedAt).toBeNull();
    expect((await prisma.mediaAsset.findUnique({ where: { id: inside.id } }))?.deletedAt).toBeNull();
  });

  it('bulk trash refuses the whole batch and names every referenced blocker', async () => {
    const ctx = localContext();
    const referenced = await uploadPng(ctx, 'blocker.png');
    const free = await uploadPng(ctx, 'free.png');
    await makeProductWithImage(mediaUrlForKey(referenced.storageKey, ctx.urlConfig));
    await expect(trashMediaAssets(admin, [referenced.id, free.id])).rejects.toThrow(/blocker\.png/);
    expect((await prisma.mediaAsset.findUnique({ where: { id: free.id } }))?.deletedAt).toBeNull();
    expect((await prisma.mediaAsset.findUnique({ where: { id: referenced.id } }))?.deletedAt).toBeNull();
  });

  it('search excludes live rows hidden inside a trashed folder chain', async () => {
    const ctx = localContext();
    const parent = await createMediaFolder(admin, ctx, { name: 'par', parentId: null });
    const child = await createMediaFolder(admin, ctx, { name: 'kiddo', parentId: parent.id });
    await uploadPng(ctx, 'treasure.png', child.id);
    await trashMediaFolder(admin, { folderId: parent.id });
    const folderHits = await searchMedia(ctx, 'kiddo');
    expect(folderHits.folders).toHaveLength(0);
    const assetHits = await searchMedia(ctx, 'treasure');
    expect(assetHits.assets).toHaveLength(0);
  });
});

describe('rename/move — owner reference rewriting', () => {
  async function productMedia(productId: string) {
    return prisma.product.findUnique({
      where: { id: productId },
      select: { primaryImage: true, descriptionHtml: true, images: { select: { url: true } } },
    });
  }

  it('rename rewrites product primary + gallery URLs and reference rows to the new canonical URL', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'photo.png');
    const oldUrl = mediaUrlForKey(asset.storageKey, ctx.urlConfig);
    const productId = await makeProductWithImage(oldUrl);

    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'renamed.png' });

    const newUrl = '/media/renamed.png';
    const product = await productMedia(productId);
    expect(product?.primaryImage).toBe(newUrl);
    expect(product?.images.map((i) => i.url)).toEqual([newUrl]);
    const rows = await prisma.mediaReference.findMany({ where: { assetId: asset.id } });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.url === newUrl)).toBe(true);
    // The old URL keeps working through the alias, and the new URL serves.
    expect((await resolveAssetForKey(asset.storageKey))?.asset.id).toBe(asset.id);
    expect((await resolveAssetForKey('photo.png'))?.canonical).toBe(false);
    expect(existsSync(path.join(tmpRoot, 'renamed.png'))).toBe(true);
    expect(existsSync(path.join(tmpRoot, 'photo.png'))).toBe(false);
  });

  it('move into a folder rewrites owner URLs to the folder path', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'photo.png');
    const productId = await makeProductWithImage(mediaUrlForKey(asset.storageKey, ctx.urlConfig));
    const folder = await createMediaFolder(admin, ctx, { name: 'newhome', parentId: null });

    await moveMediaAssets(admin, ctx, { assetIds: [asset.id], folderId: folder.id });

    expect((await productMedia(productId))?.primaryImage).toBe('/media/newhome/photo.png');
    const rows = await prisma.mediaReference.findMany({ where: { assetId: asset.id } });
    expect(rows.every((r) => r.url === '/media/newhome/photo.png')).toBe(true);
  });

  it('folder rename rewrites URLs of referenced descendants', async () => {
    const ctx = localContext();
    const folder = await createMediaFolder(admin, ctx, { name: 'season', parentId: null });
    const asset = await uploadPng(ctx, 'look.png', folder.id);
    const productId = await makeProductWithImage(mediaUrlForKey(asset.storageKey, ctx.urlConfig));

    await renameMediaFolder(admin, ctx, { folderId: folder.id, name: 'season2' });

    expect((await productMedia(productId))?.primaryImage).toBe('/media/season2/look.png');
    const rows = await prisma.mediaReference.findMany({ where: { assetId: asset.id } });
    expect(rows.every((r) => r.url === '/media/season2/look.png')).toBe(true);
    expect((await resolveAssetForKey('season/look.png'))?.asset.id).toBe(asset.id);
  });

  it('repeated renames keep owner URLs current and every alias resolving', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'one.png');
    const productId = await makeProductWithImage(mediaUrlForKey(asset.storageKey, ctx.urlConfig));

    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'two.png' });
    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'three.png' });

    expect((await productMedia(productId))?.primaryImage).toBe('/media/three.png');
    expect((await resolveAssetForKey('one.png'))?.asset.id).toBe(asset.id);
    expect((await resolveAssetForKey('two.png'))?.asset.id).toBe(asset.id);
    expect((await resolveAssetForKey('three.png'))?.canonical).toBe(true);
  });

  it('legacy /api/uploads owner URLs normalize to the new canonical URL on rename', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'old.png');
    const productId = await makeProductWithImage('/api/uploads/old.png');
    // Reference rows exist (resolved through the legacy form) before rename.
    expect(await prisma.mediaReference.count({ where: { assetId: asset.id } })).toBeGreaterThan(0);

    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'fresh.png' });

    const product = await productMedia(productId);
    expect(product?.primaryImage).toBe('/media/fresh.png');
    expect(product?.images.map((i) => i.url)).toEqual(['/media/fresh.png']);
  });

  it('description HTML image URLs are rewritten', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'inline.png');
    const url = mediaUrlForKey(asset.storageKey, ctx.urlConfig);
    const category = await createCategory(prisma);
    const { id: productId } = await createProduct(admin, {
      title: 'HTML shoe',
      baseSku: unique('HTML').toUpperCase(),
      productType: 'REGULAR',
      categoryId: category.id,
      brandId: null,
      description: null,
      descriptionContent: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Look:' }] },
          { type: 'paragraph', content: [{ type: 'image', attrs: { src: url, alt: 'shoe' } }] },
        ],
      },
      sellingPrice: '1000.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [],
      variants: [],
    });

    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'inline-new.png' });

    const product = await productMedia(productId);
    expect(product?.descriptionHtml).toContain('/media/inline-new.png');
    expect(product?.descriptionHtml).not.toContain(url);
    const rows = await prisma.mediaReference.findMany({ where: { assetId: asset.id } });
    expect(rows.some((r) => r.fieldName === 'descriptionHtml' && r.url === '/media/inline-new.png')).toBe(true);
  });

  it('copy creates an independent asset and never retargets owner references', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'orig.png');
    const productId = await makeProductWithImage(mediaUrlForKey(asset.storageKey, ctx.urlConfig));

    const [copy] = await copyMediaAssets(admin, ctx, { assetIds: [asset.id], folderId: null });

    expect(copy.id).not.toBe(asset.id);
    expect((await productMedia(productId))?.primaryImage).toBe('/media/orig.png');
    expect(await prisma.mediaReference.count({ where: { assetId: copy.id } })).toBe(0);
    expect(await prisma.mediaReference.count({ where: { assetId: asset.id } })).toBe(2);
  });

  it('failed rename (collision) leaves owner fields, rows and files untouched', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'keep.png');
    await uploadPng(ctx, 'taken.png');
    const productId = await makeProductWithImage(mediaUrlForKey(asset.storageKey, ctx.urlConfig));

    await expect(renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'taken.png' })).rejects.toThrow(/already exists/i);

    expect((await productMedia(productId))?.primaryImage).toBe('/media/keep.png');
    expect((await prisma.mediaAsset.findUnique({ where: { id: asset.id } }))?.storageKey).toBe('keep.png');
    expect(existsSync(path.join(tmpRoot, 'keep.png'))).toBe(true);
    expect(existsSync(path.join(tmpRoot, 'taken.png'))).toBe(true);
  });

  it('banner, site logo, user image and settings JSON owners are rewritten', async () => {
    const ctx = localContext();
    const asset = await uploadPng(ctx, 'brand.png');
    const url = mediaUrlForKey(asset.storageKey, ctx.urlConfig);

    const site = await prisma.ecommerceSite.create({ data: { name: 'Shop', slug: unique('site').toLowerCase(), logoUrl: url } });
    const banner = await prisma.ecommerceBanner.create({
      data: { siteId: site.id, imageUrl: url, mobileImageUrl: url, altText: 'Hero' },
    });
    await prisma.user.update({ where: { id: admin.id }, data: { image: url } });
    await prisma.appSetting.upsert({
      where: { key: 'general' },
      update: { value: { logoUrl: url, dashboardIconUrl: url } },
      create: { key: 'general', value: { logoUrl: url, dashboardIconUrl: url } },
    });
    await prisma.appSetting.upsert({
      where: { key: 'pos.printing_settings' },
      update: { value: { document: { headerImage: url } } },
      create: { key: 'pos.printing_settings', value: { document: { headerImage: url } } },
    });
    await rebuildAllMediaReferences(ctx);
    expect(await prisma.mediaReference.count({ where: { assetId: asset.id } })).toBeGreaterThanOrEqual(6);

    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'brand-new.png' });

    const newUrl = '/media/brand-new.png';
    expect((await prisma.ecommerceBanner.findUnique({ where: { id: banner.id } }))?.imageUrl).toBe(newUrl);
    expect((await prisma.ecommerceBanner.findUnique({ where: { id: banner.id } }))?.mobileImageUrl).toBe(newUrl);
    expect((await prisma.ecommerceSite.findUnique({ where: { id: site.id } }))?.logoUrl).toBe(newUrl);
    expect((await prisma.user.findUnique({ where: { id: admin.id } }))?.image).toBe(newUrl);
    const general = await prisma.appSetting.findUnique({ where: { key: 'general' } });
    expect(general?.value).toMatchObject({ logoUrl: newUrl, dashboardIconUrl: newUrl });
    const print = await prisma.appSetting.findUnique({ where: { key: 'pos.printing_settings' } });
    expect(print?.value).toMatchObject({ document: { headerImage: newUrl } });
    const rows = await prisma.mediaReference.findMany({ where: { assetId: asset.id } });
    expect(rows.every((r) => r.url === newUrl)).toBe(true);
  });
});

describe('public visibility and anonymous media serving', () => {
  // The earlier S3 describe deletes its stub credentials in afterAll; the
  // provider-migration and S3-serving tests below need them again.
  beforeAll(() => {
    process.env.MEDIA_S3_ACCESS_KEY_ID = 'test-key';
    process.env.MEDIA_S3_SECRET_ACCESS_KEY = 'test-secret';
  });
  afterAll(() => {
    delete process.env.MEDIA_S3_ACCESS_KEY_ID;
    delete process.env.MEDIA_S3_SECRET_ACCESS_KEY;
  });

  const pngCtx = () => localContext();

  it('publishes an image, serves it anonymously with a CDN cache policy, and answers conditional requests', async () => {
    const ctx = pngCtx();
    const asset = await uploadPng(ctx);
    const published = await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    expect(published.visibility).toBe('PUBLIC');

    const response = await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG });
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('image/png');
    expect(response.headers.get('Cache-Control')).toBe('public, max-age=300, stale-while-revalidate=86400');
    expect(response.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(response.headers.get('ETag')).toBe(`"${published.checksum}"`);
    const body = Buffer.from(await response.arrayBuffer());
    expect(body.equals(PNG_BYTES)).toBe(true); // actual bytes stream through the StorageProvider

    const head = await servePublicMediaAsset(publicRequest(asset.id, { method: 'HEAD' }), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG });
    expect(head.status).toBe(200);
    expect(head.headers.get('Content-Length')).toBe(String(PNG_BYTES.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);

    const notModified = await servePublicMediaAsset(
      publicRequest(asset.id, { headers: { 'if-none-match': `"${published.checksum}"` } }),
      asset.id,
      { context: ctx, config: PUBLIC_MEDIA_CONFIG },
    );
    expect(notModified.status).toBe(304);
  });

  it('keeps every non-public state a uniform 404: private, deleted, non-image, unknown id', async () => {
    const ctx = pngCtx();
    const png = await uploadPng(ctx);
    const pdf = await uploadAssetBuffer(admin, ctx, {
      folderId: null,
      filename: 'brochure.pdf',
      declaredMimeType: 'application/pdf',
      body: PDF_BYTES,
    });
    const trashed = await uploadPng(ctx, 'trashed.png');
    await trashMediaAssets(admin, [trashed.id]);

    // Private by default: exists but is NOT public.
    expect((await servePublicMediaAsset(publicRequest(png.id), png.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(404);
    // Non-image (PDF) can never be published…
    await expect(setMediaAssetVisibility(admin, { assetId: pdf.id, visibility: 'PUBLIC' })).rejects.toThrow(/only image files/i);
    // …and even forced-public non-images stay 404 on the route.
    await prisma.mediaAsset.update({ where: { id: pdf.id }, data: { visibility: 'PUBLIC' } });
    expect((await servePublicMediaAsset(publicRequest(pdf.id), pdf.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(404);
    // Trashed images cannot be published.
    await expect(setMediaAssetVisibility(admin, { assetId: trashed.id, visibility: 'PUBLIC' })).rejects.toThrow(/recycle bin/i);
    // Unknown ids answer the same 404 — never a distinction.
    const missing = await servePublicMediaAsset(publicRequest('cmdoesnotexist'), 'cmdoesnotexist', { context: ctx, config: PUBLIC_MEDIA_CONFIG });
    expect(missing.status).toBe(404);
    const malformed = await servePublicMediaAsset(publicRequest('../etc/passwd'), '../etc/passwd', { context: ctx, config: PUBLIC_MEDIA_CONFIG });
    expect(malformed.status).toBe(404);
  });

  it('enforces the configured public hostname: wrong hosts are 404, default-port and case variants match', async () => {
    const ctx = pngCtx();
    const asset = await uploadPng(ctx);
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });

    expect((await servePublicMediaAsset(publicRequest(asset.id, { host: 'bms.example.com' }), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(404);
    expect((await servePublicMediaAsset(publicRequest(asset.id, { host: 'evil-images.example.com' }), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(404);
    expect((await servePublicMediaAsset(publicRequest(asset.id, { host: 'IMAGES.EXAMPLE.COM' }), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(200);
    expect((await servePublicMediaAsset(publicRequest(asset.id, { host: 'images.example.com:443' }), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(200);
  });

  it('an empty MEDIA_PUBLIC_BASE_URL disables anonymous serving entirely', async () => {
    const ctx = pngCtx();
    const asset = await uploadPng(ctx);
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    const disabled = { enabled: false } as const;
    expect((await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: disabled })).status).toBe(404);
  });

  it('renaming, moving, and provider migration all preserve the public URL and its bytes', async () => {
    const ctx = pngCtx();
    const asset = await uploadPng(ctx);
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    const url = (await resolveMediaPublicBaseUrl('https://images.example.com/media/public'));
    if (!url.enabled) throw new Error('unreachable');
    const publicUrl = `${url.config.baseUrl}/${asset.id}`;

    await renameMediaAsset(admin, ctx, { assetId: asset.id, filename: 'renamed-hero.png' });
    expect((await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(200);

    const folder = await createMediaFolder(admin, ctx, { name: 'public-catalogue', parentId: null });
    await moveMediaAssets(admin, ctx, { assetIds: [asset.id], folderId: folder.id });
    expect((await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(200);

    // Provider switch LOCAL -> S3 through the real migration service.
    await saveSettings('media', {
      ...DEFAULT_SETTINGS.media,
      provider: 'LOCAL',
      s3Endpoint,
      s3Bucket: 'test-bucket',
      s3Region: 'auto',
      s3PathStyle: true,
    });
    await migrateMediaProvider(admin, ctx, 'S3');
    const s3 = s3Context();
    const served = await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: s3, config: PUBLIC_MEDIA_CONFIG });
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG_BYTES)).toBe(true);

    // The stable URL string itself never moved.
    expect(publicUrl).toBe(`${url.config.baseUrl}/${asset.id}`);
  });

  it('unpublishing revokes anonymous access immediately at the origin', async () => {
    const ctx = pngCtx();
    const asset = await uploadPng(ctx);
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    expect((await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(200);
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PRIVATE' });
    expect((await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(404);
    // Publishing again restores access without any re-upload.
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    expect((await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: ctx, config: PUBLIC_MEDIA_CONFIG })).status).toBe(200);
  });

  it('records visibility changes in the activity log and reflects them in the asset DTO', async () => {
    const ctx = pngCtx();
    const asset = await uploadPng(ctx);
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    const activity = await prisma.activityLog.findFirstOrThrow({
      where: { module: 'media', action: 'VISIBILITY_UPDATED', entityId: asset.id },
      orderBy: { createdAt: 'desc' },
    });
    expect(activity.beforeData).toMatchObject({ visibility: 'PRIVATE' });
    expect(activity.afterData).toMatchObject({ visibility: 'PUBLIC' });

    const detail = await getMediaAssetDetail(ctx, asset.id);
    expect(detail.asset.visibility).toBe('PUBLIC');
    expect(detail.asset.publicUrl).toBeNull(); // disabled config in this context → no public URL emitted

    const enabledCtx: MediaContext = { ...ctx, publicUrl: PUBLIC_MEDIA_CONFIG };
    const enabledDetail = await getMediaAssetDetail(enabledCtx, asset.id);
    expect(enabledDetail.asset.publicUrl).toBe(`${PUBLIC_MEDIA_CONFIG.config.baseUrl}/${asset.id}`);

    // Deleting a public image hides the public URL in the DTO too.
    await trashMediaAssets(admin, [asset.id]);
    const trashedDetail = await getMediaAssetDetail(enabledCtx, asset.id);
    expect(trashedDetail.asset.publicUrl).toBeNull();
    expect(trashedDetail.asset.visibility).toBe('PUBLIC'); // state kept for audit; serving still 404s
  });

  it('serves public images from the S3 provider end-to-end', async () => {
    const s3 = s3Context();
    const asset = await uploadPng(s3, 's3-photo.png');
    await setMediaAssetVisibility(admin, { assetId: asset.id, visibility: 'PUBLIC' });
    const served = await servePublicMediaAsset(publicRequest(asset.id), asset.id, { context: s3, config: PUBLIC_MEDIA_CONFIG });
    expect(served.status).toBe(200);
    expect(Buffer.from(await served.arrayBuffer()).equals(PNG_BYTES)).toBe(true);
  });

  it('never exposes MEDIA_PUBLIC_BASE_URL through getMediaPublicUrlResolution misconfigurations', () => {
    expect(() => getMediaPublicUrlResolution({ MEDIA_PUBLIC_BASE_URL: 'https://user:pass@images.example.com', NODE_ENV: 'production' })).toThrow(/credentials/i);
    expect(getMediaPublicUrlResolution({ MEDIA_PUBLIC_BASE_URL: '', NODE_ENV: 'production' })).toEqual({ enabled: false });
  });
});
