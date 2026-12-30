import { beforeEach, describe, expect, it, vi } from 'vitest';

const session = vi.hoisted(() => ({ getSessionUser: vi.fn() }));
const serving = vi.hoisted(() => ({ serveMediaKey: vi.fn(), servePublicMediaAsset: vi.fn() }));

vi.mock('@/lib/auth/session', () => ({ getSessionUser: session.getSessionUser }));
vi.mock('@/features/media/server', () => ({
  serveMediaKey: serving.serveMediaKey,
  servePublicMediaAsset: serving.servePublicMediaAsset,
}));

import { GET as getCanonicalMedia } from '@/app/media/[...path]/route';
import { GET as getLegacyUpload } from '@/app/api/uploads/[...path]/route';
import { GET as getPublicMedia, HEAD as headPublicMedia } from '@/app/media/public/[assetId]/route';

const okResponse = new Response('ok', { status: 200 });

beforeEach(() => {
  vi.clearAllMocks();
  serving.serveMediaKey.mockResolvedValue(okResponse);
  serving.servePublicMediaAsset.mockResolvedValue(okResponse);
});

describe('existing media routes keep requiring authentication', () => {
  it('GET /media/{key} answers 401 without a session and never reaches the serving layer', async () => {
    session.getSessionUser.mockResolvedValue(null);
    const response = await getCanonicalMedia(new Request('https://bms.example.com/media/products/shoe.png'), {
      params: Promise.resolve({ path: ['products', 'shoe.png'] }),
    });
    expect(response.status).toBe(401);
    expect(serving.serveMediaKey).not.toHaveBeenCalled();
  });

  it('GET /media/{key} with a session serves the canonical key', async () => {
    session.getSessionUser.mockResolvedValue({ id: 'user-1' });
    const response = await getCanonicalMedia(new Request('https://bms.example.com/media/products/shoe.png'), {
      params: Promise.resolve({ path: ['products', 'shoe.png'] }),
    });
    expect(response.status).toBe(200);
    expect(serving.serveMediaKey).toHaveBeenCalledWith(expect.anything(), 'products/shoe.png', 'canonical');
  });

  it('GET /api/uploads/{key} answers 401 without a session (legacy route unchanged)', async () => {
    session.getSessionUser.mockResolvedValue(null);
    const response = await getLegacyUpload(new Request('https://bms.example.com/api/uploads/shoe.png'), {
      params: Promise.resolve({ path: ['shoe.png'] }),
    });
    expect(response.status).toBe(401);
    expect(serving.serveMediaKey).not.toHaveBeenCalled();
  });

  it('GET /api/uploads/{key} with a session serves in legacy mode', async () => {
    session.getSessionUser.mockResolvedValue({ id: 'user-1' });
    await getLegacyUpload(new Request('https://bms.example.com/api/uploads/shoe.png'), {
      params: Promise.resolve({ path: ['shoe.png'] }),
    });
    expect(serving.serveMediaKey).toHaveBeenCalledWith(expect.anything(), 'shoe.png', 'legacy');
  });
});

describe('public media route delegates to the enforcing application service', () => {
  it('GET /media/public/{assetId} passes the asset id through with no session requirement', async () => {
    const response = await getPublicMedia(new Request('https://images.example.com/media/public/cmabc123'), {
      params: Promise.resolve({ assetId: 'cmabc123' }),
    });
    expect(response).toBe(okResponse);
    expect(session.getSessionUser).not.toHaveBeenCalled(); // no auth dependency by design
    expect(serving.servePublicMediaAsset).toHaveBeenCalledWith(expect.anything(), 'cmabc123');
  });

  it('HEAD is supported through the same enforcement path', async () => {
    await headPublicMedia(new Request('https://images.example.com/media/public/cmabc123', { method: 'HEAD' }), {
      params: Promise.resolve({ assetId: 'cmabc123' }),
    });
    expect(serving.servePublicMediaAsset).toHaveBeenCalledTimes(1);
  });
});
