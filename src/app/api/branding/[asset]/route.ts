import { NextResponse } from 'next/server';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { resolveUpload } from '@/lib/storage';
import { getMediaContext } from '@/features/media/server';
import { resolveAssetForKey } from '@/features/media/server';
import { storageKeyFromUrl } from '@/features/media/domain/keys';
import { getDashboardBranding } from '@/lib/settings';
import { brandingMonogramSvg, type DashboardBranding } from '@/lib/branding';

/**
 * Public, narrowly-scoped delivery of the *configured* dashboard branding
 * images (`/api/branding/logo`, `/api/branding/icon`).
 *
 * The sign-in screen and the browser favicon must show the business logo
 * before anyone is authenticated, but the generic `/api/uploads/[...path]`
 * route deliberately requires a session so product and customer uploads
 * stay private. This endpoint is the exception that proves the rule:
 *
 * - the asset segment is a fixed allow-list (`logo` | `icon`) — a request
 *   can never choose an arbitrary stored file;
 * - the only file it can serve is the one an administrator configured in
 *   General settings (`logoUrl` / `dashboardIconUrl`), and only when that
 *   value is an app-relative upload resolved inside the upload directory;
 * - external http(s) configurations redirect; anything else (unsafe
 *   schemes, legacy relative paths, missing files) falls back to the
 *   neutral generated monogram instead of an error or a leak.
 */

const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.avif': 'image/avif',
};

const CACHE_CONTROL = 'public, max-age=300, stale-while-revalidate=3600';

function monogramResponse(branding: DashboardBranding): NextResponse {
  return new NextResponse(brandingMonogramSvg(branding), {
    headers: { 'Content-Type': 'image/svg+xml', 'Cache-Control': CACHE_CONTROL },
  });
}

/**
 * Serves one configured branding value. `kind` selects which public asset
 * name an uploaded file is exposed under; the request itself never
 * influences the path — it comes from the saved settings only.
 */
async function serveConfigured(url: string, branding: DashboardBranding): Promise<NextResponse> {
  // Managed library files (canonical /media/… or legacy /api/uploads/…) are
  // streamed from whichever backend is active; the configured value is the
  // only thing that chooses the file, so this public route stays narrow.
  const context = await getMediaContext().catch(() => null);
  const key = context ? storageKeyFromUrl(url, context.urlConfig) : null;
  if (key && context) {
    const resolved = await resolveAssetForKey(key).catch(() => null);
    if (resolved) {
      try {
        const read = await context.provider.get(resolved.asset.storageKey);
        const chunks: Buffer[] = [];
        for await (const chunk of read.body) chunks.push(chunk as Buffer);
        return new NextResponse(Buffer.concat(chunks), {
          headers: { 'Content-Type': resolved.asset.mimeType, 'Cache-Control': CACHE_CONTROL },
        });
      } catch {
        // fall through to monogram
      }
    }
    return monogramResponse(branding);
  }
  if (url.startsWith('/api/uploads/')) {
    const resolved = resolveUpload(url.slice('/api/uploads/'.length));
    const type = resolved ? MIME[path.extname(resolved).toLowerCase()] : undefined;
    if (resolved && type) {
      try {
        const file = await readFile(resolved);
        return new NextResponse(new Uint8Array(file), {
          headers: { 'Content-Type': type, 'Cache-Control': CACHE_CONTROL },
        });
      } catch {
        // Configured file is gone — fall through to the neutral monogram.
      }
    }
    return monogramResponse(branding);
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return NextResponse.redirect(parsed.toString(), 307);
    }
  } catch {
    // Not a URL at all (legacy relative path, unsafe scheme, …).
  }
  return monogramResponse(branding);
}

export async function GET(_request: Request, { params }: { params: Promise<{ asset: string }> }) {
  const { asset } = await params;
  if (asset !== 'logo' && asset !== 'icon') {
    return new NextResponse('Not found', { status: 404 });
  }

  const branding = await getDashboardBranding();
  if (asset === 'icon') {
    // The favicon never uses the (possibly wide) full logo: configured
    // square icon only, otherwise the generated monogram.
    return branding.iconUrl ? serveConfigured(branding.iconUrl, branding) : monogramResponse(branding);
  }
  return branding.logoUrl ? serveConfigured(branding.logoUrl, branding) : monogramResponse(branding);
}
