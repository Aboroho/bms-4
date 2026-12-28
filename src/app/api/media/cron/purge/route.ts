import { timingSafeEqual } from 'node:crypto';
import { apiFailure, apiSuccess } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { getMediaContext } from '@/features/media/server';
import { purgeExpiredRecycleBin } from '@/features/media/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function matchesSecret(received: string | null, configured: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Recycle-bin auto-purge for schedulers (systemd timer, cron, CI). Mirrors the
 * ecommerce tracking cron contract: a >=32-byte MEDIA_CRON_SECRET presented as
 * a Bearer token. The purge itself is a no-op unless "Automatically purge the
 * recycle bin" is enabled in Media settings, and permanently deletes only
 * unreferenced items older than the configured retention.
 */
async function post(request: Request): Promise<Response> {
  const configured = process.env.MEDIA_CRON_SECRET?.trim();
  if (!configured || Buffer.byteLength(configured, 'utf8') < 32) {
    return apiFailure('INTEGRATION', 'Media recycle-bin purge cron requires MEDIA_CRON_SECRET of at least 32 bytes.', 503);
  }
  const authorization = request.headers.get('authorization') ?? '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? null;
  if (!matchesSecret(token, configured)) return apiFailure('UNAUTHENTICATED', 'A valid cron credential is required.', 401);
  try {
    const context = await getMediaContext();
    const result = await purgeExpiredRecycleBin(null, context);
    return apiSuccess(result);
  } catch {
    return apiFailure('INTERNAL', 'Media recycle-bin purge failed.', 500);
  }
}

export const POST = withApiCors(post);
export async function GET() { return apiFailure('METHOD_NOT_ALLOWED', 'Use POST for the media purge cron.', 405); }
