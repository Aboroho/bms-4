import { NextResponse } from 'next/server';

import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { requireGlobalPermission } from '@/lib/auth/authorize';
import { getSessionUser } from '@/lib/auth/session';
import { getMediaContext } from '@/features/media/server';
import { createZipDownloadStream } from '@/features/media/application/archive';

/**
 * "Download selection as ZIP" endpoint. POST body carries the explicit
 * selection (asset ids + folder ids) — never client-supplied storage paths —
 * and the response streams a bounded archive built entry by entry. Sources
 * are only read; authorization is media.read, matching the library UI, and
 * the server re-resolves every id against the database so stale or foreign
 * ids simply contribute nothing.
 */
async function postMediaDownloadZip(request: Request) {
  const user = await getSessionUser().catch(() => null);
  if (!user) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    requireGlobalPermission(user, 'media.read');
  } catch {
    return NextResponse.json({ error: 'You do not have permission to read media.' }, { status: 403 });
  }
  const body = (await request.json().catch(() => null)) as
    | { assetIds?: unknown; folderIds?: unknown; name?: unknown }
    | null;
  if (!body) return NextResponse.json({ error: 'Invalid download request.' }, { status: 400 });
  const assetIds = Array.isArray(body.assetIds)
    ? body.assetIds.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64).slice(0, 200)
    : [];
  const folderIds = Array.isArray(body.folderIds)
    ? body.folderIds.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64).slice(0, 200)
    : [];
  if (assetIds.length === 0 && folderIds.length === 0) {
    return NextResponse.json({ error: 'Nothing selected.' }, { status: 400 });
  }
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 80) : 'media';
  const context = await getMediaContext();
  const stream = createZipDownloadStream(context, { assetIds, folderIds }, name);
  return new NextResponse(stream as unknown as ReadableStream, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${encodeURIComponent(`${name}.zip`)}"`,
      'Cache-Control': 'no-store',
    },
  });
}

export const POST = withApiCors(postMediaDownloadZip);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['POST']);
}
