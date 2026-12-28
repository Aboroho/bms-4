import { NextResponse } from 'next/server';

import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { getSessionUser } from '@/lib/auth/session';
import { serveMediaKey } from '@/features/media/server';

/**
 * Legacy compatibility shim. Existing database values and hot-linked images
 * point at /api/uploads/<name>; those URLs resolve through the central media
 * library (current key or alias) so they keep working after reorganizing,
 * regardless of the active storage provider.
 */
async function getLegacyUpload(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const user = await getSessionUser();
  if (!user) return new NextResponse('Unauthorized', { status: 401 });
  const { path: segments } = await params;
  const key = segments.map((s) => decodeURIComponent(s)).join('/');
  return serveMediaKey(request, key, 'legacy');
}

export const GET = withApiCors(getLegacyUpload);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET']);
}
