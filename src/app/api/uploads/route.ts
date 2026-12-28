import { NextResponse } from 'next/server';

import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';
import { requireAnyPermission, requireGlobalPermission } from '@/lib/auth/authorize';
import { getSessionUser } from '@/lib/auth/session';
import { uploadAssetBuffer } from '@/features/media/server';
import { getMediaContext } from '@/features/media/server';
import { mediaUrlForKey } from '@/features/media/domain/keys';

/**
 * Legacy upload adapter. The single upload implementation is now the media
 * library (`uploadAssetBuffer`); this endpoint remains only so older clients
 * keep working. Files land in the library root and the response URL is the
 * canonical provider-independent media URL. Authorization accepts either
 * the media.write permission (new flow) or the historical product/printing/
 * settings permissions (existing holders keep uploading during rollout).
 */
async function postLegacyUpload(request: Request) {
  const user = await getSessionUser().catch(() => null);
  if (!user) return NextResponse.json({ error: 'Unauthorized.' }, { status: 401 });
  let allowed = false;
  try {
    requireGlobalPermission(user, 'media.write');
    allowed = true;
  } catch {
    try {
      await requireAnyPermission('products.create', 'products.media.manage', 'ecommerce.manage', 'printing.settings.manage', 'business.settings.manage');
      allowed = true;
    } catch {
      allowed = false;
    }
  }
  if (!allowed) {
    return NextResponse.json({ error: 'You do not have permission to upload images.' }, { status: 403 });
  }
  const context = await getMediaContext();
  // Pre-parse length gate: formData() buffers the body, so an honestly
  // declared oversized upload is refused before parsing (+1 MiB multipart
  // overhead). uploadAssetBuffer still enforces the exact cap per file.
  const declaredLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(declaredLength) && declaredLength > context.settings.maxFileSizeBytes + 1024 * 1024) {
    return NextResponse.json({ error: 'The upload exceeds the maximum file size.' }, { status: 413 });
  }
  const formData = await request.formData().catch(() => null);
  const file = formData?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
  try {
    const body = Buffer.from(await file.arrayBuffer());
    const asset = await uploadAssetBuffer(user, context, {
      folderId: null,
      filename: file.name || 'upload',
      declaredMimeType: file.type,
      body,
    });
    return NextResponse.json({ url: mediaUrlForKey(asset.storageKey, context.urlConfig), bytes: asset.sizeBytes });
  } catch (error) {
    const tooLarge = (error as { code?: string })?.code === 'MEDIA_FILE_TOO_LARGE';
    return NextResponse.json(
      { error: error instanceof Error ? error.message : 'Upload failed.' },
      { status: tooLarge ? 413 : 400 },
    );
  }
}

export const POST = withApiCors(postLegacyUpload);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['POST']);
}
