import { NextResponse } from 'next/server';
import { receiveCourierWebhookRequest } from '@/features/courier/server';

/**
 * Public courier webhook receiver.
 *
 * Every attempt — accepted, duplicate, rejected or failed — is audited by the
 * workflow before this route answers, and authentication signs the exact raw
 * body. Keep this handler thin: the retry semantics (2xx ack, 4xx no retry, 5xx
 * retry) are decided by the workflow, not here.
 */
export async function POST(request: Request, context: { params: Promise<{ provider: string }> }) {
  const { provider } = await context.params;
  const result = await receiveCourierWebhookRequest(request, provider);
  return NextResponse.json(result.body, { status: result.statusCode });
}
