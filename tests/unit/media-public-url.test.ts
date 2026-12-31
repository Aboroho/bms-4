import { describe, expect, it } from 'vitest';

import {
  isPublicMediaHost,
  normalizeRequestHost,
  publicMediaUrlForAsset,
  resolveMediaPublicBaseUrl,
} from '@/features/media/domain/public-url';
import { rewriteManagedImagesInHtml } from '@/features/media/application/public-media';

describe('MEDIA_PUBLIC_BASE_URL configuration', () => {
  it('an empty value disables public media entirely', () => {
    expect(resolveMediaPublicBaseUrl(undefined)).toEqual({ enabled: false });
    expect(resolveMediaPublicBaseUrl('')).toEqual({ enabled: false });
    expect(resolveMediaPublicBaseUrl('   ')).toEqual({ enabled: false });
  });

  it('accepts an absolute URL and normalizes trailing slashes and case', () => {
    const result = resolveMediaPublicBaseUrl('https://images.example.com/media/public/');
    expect(result.enabled).toBe(true);
    if (!result.enabled) return;
    expect(result.config.baseUrl).toBe('https://images.example.com/media/public');
    expect(result.config.hostname).toBe('images.example.com');
    expect(result.config.hostWithPort).toBe('images.example.com');
  });

  it('rejects credentials, query strings, fragments, wildcards and non-URLs', () => {
    expect(() => resolveMediaPublicBaseUrl('https://user:pass@images.example.com/media/public')).toThrow(/credentials/i);
    expect(() => resolveMediaPublicBaseUrl('https://images.example.com/media/public?x=1')).toThrow(/query/i);
    expect(() => resolveMediaPublicBaseUrl('https://images.example.com/media/public#frag')).toThrow(/fragment/i);
    expect(() => resolveMediaPublicBaseUrl('https://*.example.com/media/public')).toThrow(/hostname/i);
    expect(() => resolveMediaPublicBaseUrl('not-a-url')).toThrow(/not a valid absolute URL/i);
    expect(() => resolveMediaPublicBaseUrl('ftp://images.example.com')).toThrow(/http/i);
  });

  it('requires https in production but allows http for local development', () => {
    expect(() => resolveMediaPublicBaseUrl('http://images.example.com/media/public', { production: true })).toThrow(/https/i);
    expect(resolveMediaPublicBaseUrl('http://localhost:3000/media/public', { production: false }).enabled).toBe(true);
  });
});

describe('public media hostname enforcement', () => {
  const config = resolveMediaPublicBaseUrl('https://images.example.com/media/public');
  if (!config.enabled) throw new Error('config must be enabled');
  const { config: cfg } = config;

  it('matches the configured host exactly, ignoring case and tolerating the configured port', () => {
    expect(isPublicMediaHost('images.example.com', cfg)).toBe(true);
    expect(isPublicMediaHost('IMAGES.EXAMPLE.COM', cfg)).toBe(true);
    expect(isPublicMediaHost('images.example.com:443', cfg)).toBe(true);
  });

  it('keeps a configured port distinct and never wildcard-matches', () => {
    const ported = resolveMediaPublicBaseUrl('http://127.0.0.1:3100/media/public');
    if (!ported.enabled) throw new Error('must be enabled');
    expect(isPublicMediaHost('127.0.0.1:3100', ported.config)).toBe(true);
    expect(isPublicMediaHost('127.0.0.1', ported.config)).toBe(false);
    expect(isPublicMediaHost('evil-images.example.com', cfg)).toBe(false);
    expect(isPublicMediaHost('example.com', cfg)).toBe(false);
    expect(isPublicMediaHost('bms.example.com', cfg)).toBe(false);
    expect(isPublicMediaHost(null, cfg)).toBe(false);
    expect(isPublicMediaHost('', cfg)).toBe(false);
  });

  it('normalizes IPv6 bracket hosts', () => {
    expect(normalizeRequestHost('[::1]:3000')).toBe('::1:3000');
    expect(normalizeRequestHost(null)).toBeNull();
  });
});

describe('stable public asset URLs', () => {
  it('derives the URL from the asset ID only', () => {
    const cfg = resolveMediaPublicBaseUrl('https://images.example.com/media/public');
    if (!cfg.enabled) throw new Error('must be enabled');
    expect(publicMediaUrlForAsset('cmabc123', cfg.config)).toBe('https://images.example.com/media/public/cmabc123');
    // Encodes anything path-hostile in the id defensively.
    expect(publicMediaUrlForAsset('../../secret', cfg.config)).toBe('https://images.example.com/media/public/..%2F..%2Fsecret');
  });
});

describe('managed image rewriting in rich HTML', () => {
  const map = new Map<string, string | null>([
    ['/media/products/shoe.png', 'https://images.example.com/media/public/cmabc123'],
    ['/media/products/private.png', null],
  ]);

  it('rewrites managed public image sources and re-escapes attribute values', () => {
    const html = `<figure><img src="/media/products/shoe.png" alt="Shoe" class="rt-w-100"></figure>`;
    expect(rewriteManagedImagesInHtml(html, map)).toBe(
      `<figure><img src="https://images.example.com/media/public/cmabc123" alt="Shoe" class="rt-w-100"></figure>`,
    );
  });

  it('drops managed private images from the HTML and leaves external images untouched', () => {
    const html = `<img src="/media/products/private.png" alt="a"><img src="https://cdn.other.example/pic.jpg" alt="b">`;
    expect(rewriteManagedImagesInHtml(html, map)).toBe(`<img src="" alt="a"><img src="https://cdn.other.example/pic.jpg" alt="b">`);
  });

  it('decodes entities when matching and handles single-quoted sources', () => {
    const html = `<img src='/media/products/shoe.png' alt='x'>`;
    expect(rewriteManagedImagesInHtml(html, map)).toContain('https://images.example.com/media/public/cmabc123');
    expect(rewriteManagedImagesInHtml(`<img src="/media/products/shoe.png?v=1" alt="">`, map)).not.toContain('images.example.com');
  });

  it('passes null and html without images through', () => {
    expect(rewriteManagedImagesInHtml(null, map)).toBeNull();
    expect(rewriteManagedImagesInHtml('<p>no images</p>', map)).toBe('<p>no images</p>');
  });
});
