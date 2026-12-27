import { NextResponse } from 'next/server';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';

import { saveUpload } from '@/lib/storage';
import { maxUploadBytes, uploadSizeErrorMessage } from '@/lib/storage/upload-limit';
import { requireAnyPermission } from '@/lib/auth/authorize';

/**
 * Product image upload. Validates session + permission + size + file signature
 * before writing, so a renamed executable cannot be stored as an image.
 *
 * The size limit is resolved through the shared parser in
 * `@/lib/storage/upload-limit` — the same resolved value `saveUpload` enforces,
 * so the API and the storage layer can never disagree. It defaults to 5 MB and
 * a blank or invalid `MAX_UPLOAD_BYTES` can never disable uploads. A file
 * exactly at the limit is accepted; only larger files are rejected with 413.
 */
async function postUpload(request: Request) {
  try {
    // Product/media/ecommerce editors upload catalogue images; printing
    // settings managers upload the courier-label brand image through the same
    // endpoint (same session, signature, size and storage validation).
    // General settings managers upload the business/dashboard logo here too.
    await requireAnyPermission('products.create', 'products.media.manage', 'ecommerce.manage', 'printing.settings.manage', 'business.settings.manage');
  } catch {
    return NextResponse.json({ error: 'You do not have permission to upload images.' }, { status: 403 });
  }
  const formData = await request.formData().catch(() => null);
  const file = formData?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
  const maxBytes = maxUploadBytes();
  if (file.size > maxBytes) {
    return NextResponse.json({ error: uploadSizeErrorMessage(maxBytes) }, { status: 413 });
  }
  const header = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  const signature = Array.from(header)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
  const looksImage =
    signature.startsWith('ffd8ff') ||
    signature.startsWith('89504e47') ||
    signature.startsWith('474946') ||
    signature.startsWith('524946') ||
    signature.startsWith('00000018') ||
    signature.startsWith('00000020');
  if (!looksImage) return NextResponse.json({ error: 'Only image files are supported.' }, { status: 415 });
  try {
    const stored = await saveUpload(file);
    return NextResponse.json({ url: stored.url, bytes: stored.bytes });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Upload failed.' }, { status: 400 });
  }
}

export const POST = withApiCors(postUpload);

export function OPTIONS(request: Request) {
  return apiCorsPreflight(request, ['POST']);
}
