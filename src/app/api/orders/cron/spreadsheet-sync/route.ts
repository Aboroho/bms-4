import { timingSafeEqual } from 'node:crypto';
import { apiFailure, apiSuccess } from '@/lib/api/http';
import { withApiCors } from '@/lib/api/cors';
import { processOrderSpreadsheetOutbox, spreadsheetSyncBacklog } from '@/features/order-spreadsheet-sync/server';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function matchesSecret(received: string | null, configured: string): boolean {
  if (!received) return false;
  const a = Buffer.from(received, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Durable order-spreadsheet synchronization worker trigger for external
 * schedulers (Dokploy cron, systemd timer, or any HTTP cron). Mirrors the
 * ecommerce/media cron contract: a >=32-byte ORDER_SPREADSHEET_SYNC_CRON_SECRET
 * presented as a Bearer token, POST only, bounded batch + deadline. The
 * queue itself is durable in PostgreSQL; this endpoint only drains it.
 */
async function post(request: Request): Promise<Response> {
  const configured = process.env.ORDER_SPREADSHEET_SYNC_CRON_SECRET?.trim();
  if (!configured || Buffer.byteLength(configured, 'utf8') < 32) {
    return apiFailure('INTEGRATION', 'Order spreadsheet sync cron requires a secret of at least 32 bytes.', 503);
  }
  const authorization = request.headers.get('authorization') ?? '';
  const token = authorization.match(/^Bearer\s+(.+)$/i)?.[1]?.trim() ?? null;
  if (!matchesSecret(token, configured)) return apiFailure('UNAUTHENTICATED', 'A valid cron credential is required.', 401);
  try {
    const requested = Number(new URL(request.url).searchParams.get('limit') ?? '');
    const limit = Number.isInteger(requested) && requested >= 1 && requested <= 100 ? requested : 25;
    const result = await processOrderSpreadsheetOutbox({
      limit,
      deadlineAtMs: Date.now() + 50_000,
    });
    const backlog = await spreadsheetSyncBacklog();
    return apiSuccess({ ...result, backlog });
  } catch {
    return apiFailure('INTERNAL', 'Order spreadsheet sync processing failed.', 500);
  }
}

export const POST = withApiCors(post);
export async function GET() { return apiFailure('METHOD_NOT_ALLOWED', 'Use POST for the order spreadsheet sync cron.', 405); }
