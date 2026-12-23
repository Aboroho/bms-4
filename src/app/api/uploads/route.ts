import { NextResponse } from 'next/server';
import { apiCorsPreflight, withApiCors } from '@/lib/api/cors';

import { saveUpload } from '@/lib/storage';
import { requireAnyPermission } from '@/lib/auth/authorize';

const MAX_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? 5 * 1024 * 1024);

/**
 * Product image upload. Validates session + permission + size + file signature
 * before writing, so a renamed executable cannot be stored as an image.
 */
async function postUpload(request: Request) {
  try {
    await requireAnyPermission('products.create', 'products.media.manage', 'ecommerce.manage');
  } catch {
    return NextResponse.json({ error: 'You do not have permission to upload images.' }, { status: 403 });
  }
  const formData = await request.formData().catch(() => null);
  const file = formData?.get('file');
  if (!(file instanceof File)) return NextResponse.json({ error: 'No file uploaded.' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Image is too large.' }, { status: 413 });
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
