import { NextResponse } from 'next/server';

import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { requireGlobalPermission } from '@/lib/auth/authorize';
import { getSessionUser } from '@/lib/auth/session';
import { uploadAssetBuffer } from '@/features/media/server';
import { getMediaContext } from '@/features/media/server';
import { toAssetDto } from '@/features/media/server';
import { ensureMediaFolderPath } from '@/features/media/application/folders';

/**
 * Media-library upload endpoint (multipart). Used by the media manager and
 * the central picker with XHR so per-file progress works. Authorization:
 * media.write. Response carries a per-file result list so partial failures
 * can be retried individually; the overall status is 200 when the request
 * was processed, 400/403 for request-level failures.
 */
async function postMediaUpload(request: Request) {
  const user = await getSessionUser().catch(() => null);
  if (!user) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  try {
    requireGlobalPermission(user, 'media.write');
  } catch {
    return NextResponse.json({ error: 'You do not have permission to upload media.' }, { status: 403 });
  }
  const context = await getMediaContext();
  // Pre-parse length gate: formData() buffers the whole multipart body, so
  // an honestly declared oversized request is refused before parsing
  // (+1 MiB multipart overhead; per-file caps still apply after parsing).
  const declaredLength = Number(request.headers.get('content-length'));
  const maxDeclaredBytes =
    context.settings.maxFilesPerUpload * context.settings.maxFileSizeBytes + 1024 * 1024;
  if (Number.isFinite(declaredLength) && declaredLength > maxDeclaredBytes) {
    return NextResponse.json(
      { error: 'The upload exceeds the maximum size for this request.' },
      { status: 400 },
    );
  }
  const formData = await request.formData().catch(() => null);
  if (!formData) return NextResponse.json({ error: 'Invalid upload request.' }, { status: 400 });
  const files = formData.getAll('file').filter((v): v is File => v instanceof File);
  if (files.length === 0) return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });

  if (files.length > context.settings.maxFilesPerUpload) {
    return NextResponse.json(
      { error: `You can upload at most ${context.settings.maxFilesPerUpload} files at once.` },
      { status: 400 },
    );
  }
  const folderRaw = formData.get('folderId');
  const folderId = typeof folderRaw === 'string' && folderRaw.trim() ? folderRaw.trim() : null;
  // Folder uploads carry a sanitized RELATIVE path per file ("trip/2024");
  // the server resolves-or-creates that hierarchy beneath the destination.
  // Client paths are never trusted structurally — every segment is
  // sanitized server-side and capped in depth.
  const folderPathRaw = formData.get('folderPath');
  const folderPath = typeof folderPathRaw === 'string' ? folderPathRaw : '';

  const results: Array<
    | { filename: string; ok: true; asset: ReturnType<typeof toAssetDto> }
    | { filename: string; ok: false; error: string }
  > = [];
  // Resolve the relative folder hierarchy once per request: every file of a
  // dropped/uploaded folder shares the same base path prefix length.
  let resolvedFolderId = folderId;
  try {
    if (folderPath.trim()) {
      const resolved = await ensureMediaFolderPath(user, context, { parentId: folderId, relativePath: folderPath });
      resolvedFolderId = resolved.id;
    }
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'The folder destination could not be created.' },
      { status: 400 },
    );
  }
  for (const file of files) {
    try {
      const body = Buffer.from(await file.arrayBuffer());
      const asset = await uploadAssetBuffer(user, context, {
        folderId: resolvedFolderId,
        filename: file.name,
        declaredMimeType: file.type,
        body,
      });
      results.push({ filename: file.name, ok: true, asset: toAssetDto(asset, 0, context) });
    } catch (error) {
      results.push({
        filename: file.name,
        ok: false,
        error: error instanceof Error ? error.message : 'Upload failed.',
      });
    }
  }
  return NextResponse.json({ results });
}

export const POST = withApiCors(postMediaUpload);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['POST']);
}
