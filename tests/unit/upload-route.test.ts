import { beforeEach, describe, expect, it, vi } from 'vitest';

const authorize = vi.hoisted(() => ({
  requireAnyPermission: vi.fn(),
  requireGlobalPermission: vi.fn(),
}));
const session = vi.hoisted(() => ({ getSessionUser: vi.fn() }));
const assets = vi.hoisted(() => ({ uploadAssetBuffer: vi.fn() }));
const context = vi.hoisted(() => ({ getMediaContext: vi.fn() }));

vi.mock('@/lib/auth/authorize', () => ({
  requireAnyPermission: authorize.requireAnyPermission,
  requireGlobalPermission: authorize.requireGlobalPermission,
}));
vi.mock('@/lib/auth/session', () => ({ getSessionUser: session.getSessionUser }));
vi.mock('@/features/media/application/assets', () => ({ uploadAssetBuffer: assets.uploadAssetBuffer }));
vi.mock('@/features/media/application/context', () => ({ getMediaContext: context.getMediaContext }));

import { POST } from '@/app/api/uploads/route';

const fakeAsset = { id: 'asset-1', storageKey: 'logo.png', sizeBytes: 11 };

function pngUpload(): Request {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const form = new FormData();
  form.append('file', new File([pngHeader], 'logo.png', { type: 'image/png' }));
  return new Request('http://localhost/api/uploads', { method: 'POST', body: form });
}

beforeEach(() => {
  vi.clearAllMocks();
  session.getSessionUser.mockResolvedValue({ id: 'user-1', name: 'Tester', isSuperAdmin: false });
  // The route reads settings.maxFileSizeBytes for its pre-parse length gate,
  // so the mock mirrors the real MediaContext shape (settings always present).
  context.getMediaContext.mockResolvedValue({
    urlConfig: { baseMediaUrl: '' },
    settings: { maxFileSizeBytes: 5 * 1024 * 1024, maxFilesPerUpload: 10 },
  });
  assets.uploadAssetBuffer.mockResolvedValue(fakeAsset);
});

describe('POST /api/uploads (legacy adapter into the media library)', () => {
  it('allows holders of the historical upload permissions and returns the canonical media URL', async () => {
    authorize.requireGlobalPermission.mockImplementation(() => { throw new Error('no media.write'); });
    authorize.requireAnyPermission.mockResolvedValue(undefined);
    const response = await POST(pngUpload());
    expect(response.status).toBe(200);
    const permissions = authorize.requireAnyPermission.mock.calls[0] as unknown[];
    expect(permissions).toContain('products.create');
    expect(permissions).toContain('business.settings.manage');
    await expect(response.json()).resolves.toMatchObject({ url: '/media/logo.png', bytes: 11 });
  });

  it('allows media.write holders directly', async () => {
    authorize.requireGlobalPermission.mockImplementation(() => undefined);
    const response = await POST(pngUpload());
    expect(response.status).toBe(200);
    expect(authorize.requireAnyPermission).not.toHaveBeenCalled();
  });

  it('rejects callers without any upload permission and never touches storage', async () => {
    authorize.requireGlobalPermission.mockImplementation(() => { throw new Error('forbidden'); });
    authorize.requireAnyPermission.mockRejectedValue(new Error('forbidden'));
    const response = await POST(pngUpload());
    expect(response.status).toBe(403);
    expect(assets.uploadAssetBuffer).not.toHaveBeenCalled();
  });

  it('maps oversize rejections to 413', async () => {
    authorize.requireGlobalPermission.mockImplementation(() => undefined);
    const error = Object.assign(new Error('File is too large — files must be 10 MB or smaller.'), { code: 'MEDIA_FILE_TOO_LARGE' });
    assets.uploadAssetBuffer.mockRejectedValue(error);
    const response = await POST(pngUpload());
    expect(response.status).toBe(413);
  });
});
