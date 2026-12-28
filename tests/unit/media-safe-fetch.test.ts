import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  fetchMediaUrl,
  resolveSafeFetchTarget,
  type SafeFetchResolver,
} from '@/features/media/infrastructure/safe-fetch';
import { isPublicIpAddress } from '@/lib/public-ip';

/**
 * SSRF defences for media URL import. A throwaway HTTP server on loopback
 * stands in for the public internet: the injected classifier permits the
 * loopback test address ONLY, and real classification still applies to every
 * other address — so redirect-to-private and mixed-DNS answers are exercised
 * against the production classifier.
 */

const PNG_HEAD = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

let server: Server;
let port: number;
let hits: string[] = [];

const testIsPublic = (address: string) => address === '127.0.0.1' || isPublicIpAddress(address);

const resolver: SafeFetchResolver = async (hostname) => {
  if (hostname === 'private.lan') return [{ address: '10.1.2.3', family: 4 }];
  if (hostname === 'mixed.lan') return [{ address: '93.184.216.34', family: 4 }, { address: '192.168.1.9', family: 4 }];
  return [{ address: '127.0.0.1', family: 4 }];
};

beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(req.url ?? '');
    const url = req.url ?? '/';
    if (url.startsWith('/ok')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(PNG_HEAD);
    } else if (url.startsWith('/big')) {
      res.writeHead(200, { 'content-type': 'image/png' });
      // Stream well past any small test cap, in pieces.
      for (let i = 0; i < 16; i += 1) res.write(Buffer.alloc(1024, 65));
      res.end();
    } else if (url.startsWith('/slow')) {
      // Never respond; the client-side timeout must fire.
    } else if (url.startsWith('/redir-private')) {
      res.writeHead(302, { location: 'http://private.lan/secret' });
      res.end();
    } else if (url.startsWith('/redir-ok')) {
      res.writeHead(302, { location: '/ok' });
      res.end();
    } else if (url.startsWith('/redir-loop')) {
      res.writeHead(302, { location: '/redir-loop' });
      res.end();
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeAll(() => {
  hits = [];
});

const mediaUrl = (path: string) => `http://cdn.mediahub.io:${port}${path}`;

describe('media import SSRF classification (production classifier)', () => {
  it('rejects private, loopback, link-local and reserved IPv4 literals', () => {
    for (const ip of ['10.0.0.5', '127.0.0.1', '192.168.0.1', '172.16.0.1', '169.254.1.1', '100.64.0.1', '0.0.0.0', '198.51.100.7']) {
      expect(isPublicIpAddress(ip), ip).toBe(false);
    }
  });

  it('rejects loopback, unique-local, link-local and IPv4-mapped private IPv6', () => {
    for (const ip of ['::1', '::', 'fe80::1', 'fc00::1', 'fd12::1', '::ffff:127.0.0.1', '::ffff:10.0.0.9', '64:ff9b::a9fe:101']) {
      expect(isPublicIpAddress(ip), ip).toBe(false);
    }
    expect(isPublicIpAddress('2606:4700:4700::1111')).toBe(true);
    expect(isPublicIpAddress('93.184.216.34')).toBe(true);
  });

  it('blocks literal non-public targets before any DNS or connection', async () => {
    await expect(resolveSafeFetchTarget('http://10.0.0.5/x.png')).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
    await expect(resolveSafeFetchTarget('http://[::1]/x.png')).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
    await expect(resolveSafeFetchTarget('http://[::ffff:127.0.0.1]/x.png')).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
    await expect(resolveSafeFetchTarget('http://localhost/x.png')).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
    await expect(resolveSafeFetchTarget('http://service.internal/x.png')).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
  });

  it('rejects a hostname whose DNS answers mix public and private addresses', async () => {
    await expect(
      resolveSafeFetchTarget(mediaUrl('/ok'), { resolver, isPublicAddress: isPublicIpAddress }),
    ).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
    await expect(
      resolveSafeFetchTarget('http://mixed.lan/x.png', { resolver, isPublicAddress: testIsPublic }).catch((e) => e),
    ).resolves.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
  });

  it('rejects credentials, non-http schemes and unresolvable hosts', async () => {
    await expect(resolveSafeFetchTarget('https://user:pass@cdn.mediahub.io/x.png', { resolver, isPublicAddress: testIsPublic }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(resolveSafeFetchTarget('ftp://cdn.mediahub.io/x.png', { resolver, isPublicAddress: testIsPublic }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(resolveSafeFetchTarget('not a url', { resolver, isPublicAddress: testIsPublic }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
    const failingResolver: SafeFetchResolver = async () => { throw new Error('ENOTFOUND'); };
    await expect(resolveSafeFetchTarget(mediaUrl('/ok'), { resolver: failingResolver, isPublicAddress: testIsPublic }))
      .rejects.toMatchObject({ code: 'VALIDATION' });
  });
});

describe('pinned fetching with redirect re-validation', () => {
  it('connects to the validated address without a second DNS resolution (rebinding-proof)', async () => {
    const countingResolver = vi.fn(resolver);
    const result = await fetchMediaUrl(mediaUrl('/ok'), {
      maxBytes: 1024 * 1024,
      resolver: countingResolver,
      isPublicAddress: testIsPublic,
    });
    expect(result.status).toBe(200);
    expect(result.body.equals(PNG_HEAD)).toBe(true);
    expect(result.finalUrl.pathname).toBe('/ok');
    // Exactly one resolution for the single hop: the pinned address is used
    // for the connection itself, so a rebinding second lookup never happens.
    expect(countingResolver.mock.calls.filter(([host]) => host === 'cdn.mediahub.io')).toHaveLength(1);
    expect(hits).toContain('/ok');
  });

  it('follows a same-host relative redirect', async () => {
    const result = await fetchMediaUrl(mediaUrl('/redir-ok'), {
      maxBytes: 1024 * 1024,
      resolver,
      isPublicAddress: testIsPublic,
    });
    expect(result.status).toBe(200);
    expect(result.finalUrl.pathname).toBe('/ok');
    expect(result.body.equals(PNG_HEAD)).toBe(true);
  });

  it('rejects a redirect to a private address', async () => {
    await expect(fetchMediaUrl(mediaUrl('/redir-private'), {
      maxBytes: 1024 * 1024,
      resolver,
      isPublicAddress: testIsPublic,
    })).rejects.toMatchObject({ code: 'MEDIA_IMPORT_BLOCKED' });
  });

  it('stops redirect loops at the hop limit', async () => {
    await expect(fetchMediaUrl(mediaUrl('/redir-loop'), {
      maxBytes: 1024 * 1024,
      maxRedirects: 3,
      resolver,
      isPublicAddress: testIsPublic,
    })).rejects.toMatchObject({ code: 'MEDIA_IMPORT_FAILED' });
  });

  it('aborts while streaming once the byte cap is exceeded', async () => {
    await expect(fetchMediaUrl(mediaUrl('/big'), {
      maxBytes: 2048,
      resolver,
      isPublicAddress: testIsPublic,
    })).rejects.toMatchObject({ code: 'MEDIA_FILE_TOO_LARGE' });
  });

  it('times out a hung response', async () => {
    await expect(fetchMediaUrl(mediaUrl('/slow'), {
      maxBytes: 1024 * 1024,
      timeoutMs: 150,
      resolver,
      isPublicAddress: testIsPublic,
    })).rejects.toMatchObject({ code: 'MEDIA_IMPORT_FAILED' });
  });
});
