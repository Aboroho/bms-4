import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveBranding } from '@/lib/branding';

const settings = vi.hoisted(() => ({ getDashboardBranding: vi.fn() }));
vi.mock('@/lib/settings', () => ({ getDashboardBranding: settings.getDashboardBranding }));

import { GET } from '@/app/api/branding/[asset]/route';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9, 9]);

let uploadDir: string;
const previousUploadDir = process.env.UPLOAD_DIR;

beforeAll(async () => {
  uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'branding-test-'));
  await fs.writeFile(path.join(uploadDir, 'icon.png'), PNG_BYTES);
  await fs.writeFile(path.join(uploadDir, 'secret.txt'), 'do not serve');
  process.env.UPLOAD_DIR = uploadDir;
});

afterAll(async () => {
  if (previousUploadDir === undefined) delete process.env.UPLOAD_DIR;
  else process.env.UPLOAD_DIR = previousUploadDir;
  await fs.rm(uploadDir, { recursive: true, force: true });
});

beforeEach(() => {
  settings.getDashboardBranding.mockReset();
});

function configure(general: Parameters<typeof resolveBranding>[0]) {
  settings.getDashboardBranding.mockResolvedValue(resolveBranding(general));
}

function get(asset: string): Promise<Response> {
  return GET(new Request(`http://localhost/api/branding/${asset}`), { params: Promise.resolve({ asset }) }) as Promise<Response>;
}

describe('GET /api/branding/[asset]', () => {
  it('404s unknown asset names instead of serving arbitrary paths', async () => {
    configure({ businessName: 'Tasnim' });
    expect((await get('secret.txt')).status).toBe(404);
    expect((await get('../icon')).status).toBe(404);
  });

  it('serves the configured uploaded icon without requiring a session', async () => {
    configure({ businessName: 'Tasnim', dashboardIconUrl: '/api/uploads/icon.png' });
    const response = await get('icon');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/png');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('serves a generated monogram favicon when no icon is configured', async () => {
    configure({ businessName: 'Tasnim Traders', logoUrl: '/api/uploads/icon.png' });
    const response = await get('icon');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/svg+xml');
    const svg = await response.text();
    expect(svg).toContain('TT');
    // The wide logo is never used as the favicon.
    expect(svg).not.toContain('89504e47');
  });

  it('redirects to an external configured logo URL', async () => {
    configure({ businessName: 'Tasnim', logoUrl: 'https://example.com/logo.png' });
    const response = await get('logo');
    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://example.com/logo.png');
  });

  it('never serves files outside the configured value, even under /api/uploads/', async () => {
    configure({ businessName: 'Tasnim', logoUrl: '/api/uploads/../secret.txt' });
    const response = await get('logo');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/svg+xml');
    expect(await response.text()).not.toContain('do not serve');
  });

  it('does not redirect unsafe configured schemes', async () => {
    configure({ businessName: 'Tasnim', logoUrl: 'javascript:alert(1)' });
    const response = await get('logo');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/svg+xml');
  });

  it('falls back to the monogram when the configured upload is missing', async () => {
    configure({ businessName: 'Tasnim', logoUrl: '/api/uploads/gone.png' });
    const response = await get('logo');
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('image/svg+xml');
  });
});
