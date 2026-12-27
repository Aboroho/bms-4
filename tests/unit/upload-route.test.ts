import { beforeEach, describe, expect, it, vi } from 'vitest';

const authorize = vi.hoisted(() => ({ requireAnyPermission: vi.fn() }));
const storage = vi.hoisted(() => ({ saveUpload: vi.fn() }));

vi.mock('@/lib/auth/authorize', () => ({ requireAnyPermission: authorize.requireAnyPermission }));
vi.mock('@/lib/storage', () => ({ saveUpload: storage.saveUpload }));

import { POST } from '@/app/api/uploads/route';

function pngUpload(): Request {
  const pngHeader = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
  const form = new FormData();
  form.append('file', new File([pngHeader], 'logo.png', { type: 'image/png' }));
  return new Request('http://localhost/api/uploads', { method: 'POST', body: form });
}

beforeEach(() => {
  authorize.requireAnyPermission.mockReset();
  storage.saveUpload.mockReset();
  storage.saveUpload.mockResolvedValue({ url: '/api/uploads/logo.png', bytes: 11 });
});

describe('POST /api/uploads authorization', () => {
  it('allows a General settings manager (business.settings.manage) to upload the logo', async () => {
    authorize.requireAnyPermission.mockResolvedValue(undefined);
    const response = await POST(pngUpload());
    expect(response.status).toBe(200);
    const permissions = authorize.requireAnyPermission.mock.calls[0] as string[];
    expect(permissions).toContain('business.settings.manage');
    expect(permissions).toContain('products.create');
    await expect(response.json()).resolves.toMatchObject({ url: '/api/uploads/logo.png' });
  });

  it('rejects callers without any upload permission', async () => {
    authorize.requireAnyPermission.mockRejectedValue(new Error('forbidden'));
    const response = await POST(pngUpload());
    expect(response.status).toBe(403);
    expect(storage.saveUpload).not.toHaveBeenCalled();
  });
});
