import { timingSafeEqual } from 'node:crypto';
import { apiFailure, apiSuccess } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { processEcommerceTrackingRetries } from '@/features/ecommerce/tracking';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function matchesSecret(received: string | null, configured: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

async function post(request: Request): Promise<Response> {
  const configured = process.env.ECOMMERCE_CRON_SECRET?.trim();
  if (!configured || Buffer.byteLength(configured, 'utf8') < 32) {
    return apiFailure('INTEGRATION', 'Tracking retry cron requires a secret of at least 32 bytes.', 503);
  }
  const authorization = request.headers.get('authorization') ?? '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? null;
  if (!matchesSecret(token, configured)) return apiFailure('UNAUTHENTICATED', 'A valid cron credential is required.', 401);
  try {
    return apiSuccess(await processEcommerceTrackingRetries());
  } catch {
    return apiFailure('INTERNAL', 'Tracking retry processing failed.', 500);
  }
}

export const POST = withApiCors(post);
export async function GET() { return apiFailure('METHOD_NOT_ALLOWED', 'Use POST for the tracking retry cron.', 405); }
