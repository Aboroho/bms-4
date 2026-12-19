import { timingSafeEqual } from 'node:crypto';
import { apiFailure, apiSuccess } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { processEcommerceTrackingRetries } from '@/features/ecommerce/infrastructure/tracking';
import { processEcommerceTrackingEventRetries } from '@/features/ecommerce/application/event-tracking';
import { pruneEcommerceVisitorSessions } from '@/features/ecommerce/application/queries/analytics';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
// Divide a 40-record total across both queues; process sequentially to keep the
// two queues' bounded workers from exceeding the route's 10-delivery limit.
const RETRY_BATCH_LIMIT = 40;
const RETRY_BATCH_PER_QUEUE = RETRY_BATCH_LIMIT / 2;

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
    const webhookEvents = await processEcommerceTrackingRetries(RETRY_BATCH_PER_QUEUE);
    const platformEvents = await processEcommerceTrackingEventRetries(RETRY_BATCH_PER_QUEUE);
    const expiredVisitorSessionsDeleted = await pruneEcommerceVisitorSessions(1000);
    return apiSuccess({ webhookEvents, platformEvents, expiredVisitorSessionsDeleted });
  } catch {
    return apiFailure('INTERNAL', 'Tracking retry processing failed.', 500);
  }
}

export const POST = withApiCors(post);
export async function GET() { return apiFailure('METHOD_NOT_ALLOWED', 'Use POST for the tracking retry cron.', 405); }
