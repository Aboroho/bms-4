import { NextResponse, type NextRequest } from 'next/server';

import { getPermittedUser } from '@/lib/auth/session';
import { toActionResult } from '@/lib/errors';
import { loadAttachmentForUser } from '@/features/communications/server';

/**
 * Protected chat media endpoint — the ONLY way browsers receive attachment
 * binaries. Authorization: the signed-in user must hold
 * `communications.history.view` in the account’s store (checked against the
 * conversation resolved from the attachment row itself). Streams from
 * durable storage; backgrounds/hydrates Meta references on first use.
 * Temporary Meta URLs, access tokens and filesystem paths never appear.
 */

export const dynamic = 'force-dynamic';

const STATUS_BY_CODE: Record<string, number> = {
  VALIDATION: 409,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  UNAUTHORIZED: 401,
};

function contentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const asciiName = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const encoded = encodeURIComponent(filename);
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encoded}`;
}

export async function GET(request: NextRequest, context: { params: Promise<{ attachmentId: string }> }) {
  const { attachmentId } = await context.params;
  try {
    const user = await getPermittedUser();
    const served = await loadAttachmentForUser(user, attachmentId);
    const forceDownload = request.nextUrl.searchParams.get('download') === '1';
    return new NextResponse(new Uint8Array(served.bytes), {
      status: 200,
      headers: {
        'Content-Type': served.mimeType,
        'Content-Length': String(served.bytes.length),
        'Content-Disposition': contentDisposition(forceDownload ? 'attachment' : served.disposition, served.filename),
        // Media is permission-scoped; never let a shared cache serve it.
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  } catch (error) {
    const result = toActionResult(error);
    const status = STATUS_BY_CODE[result.code ?? ''] ?? 400;
    return NextResponse.json(result, { status });
  }
}
