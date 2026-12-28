import { NextResponse } from 'next/server';

import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { getSessionUser } from '@/lib/auth/session';
import { serveMediaKey } from '@/features/media/server';

/**
 * Canonical provider-independent media URLs: /media/<folder>/<file>.
 * Requires an authenticated session (same bar as the legacy uploads route —
 * browsing the library additionally requires media.read, enforced by the
 * media feature's actions). Aliased (renamed/moved) keys 302 to the
 * canonical URL.
 */
async function getMedia(request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const user = await getSessionUser();
  if (!user) return new NextResponse('Unauthorized', { status: 401 });
  const { path: segments } = await params;
  const key = segments.map((s) => decodeURIComponent(s)).join('/');
  return serveMediaKey(request, key, 'canonical');
}

export const GET = withApiCors(getMedia);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['GET']);
}
