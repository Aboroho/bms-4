import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { resolveUpload } from '@/lib/storage';
import { getSessionUser } from '@/lib/auth/session';

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

/** Serves locally stored product images. Requires an authenticated session. */
export async function GET(_request: Request, { params }: { params: Promise<{ path: string[] }> }) {
  const user = await getSessionUser();
  if (!user) return new NextResponse('Unauthorized', { status: 401 });
  const { path: segments } = await params;
  const relative = segments.join('/');
  const resolved = resolveUpload(relative);
  if (!resolved) return new NextResponse('Not found', { status: 404 });
  try {
    const file = await readFile(resolved);
    const type = MIME[path.extname(resolved).toLowerCase()] ?? 'application/octet-stream';
    return new NextResponse(new Uint8Array(file), {
      headers: { 'Content-Type': type, 'Cache-Control': 'private, max-age=31536000, immutable' },
    });
  } catch {
    return new NextResponse('Not found', { status: 404 });
  }
}
