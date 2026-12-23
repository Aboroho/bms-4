import { NextResponse, type NextRequest } from 'next/server';
import { getPermittedUser } from '@/lib/auth/session';
import { toActionResult } from '@/lib/errors';
import { markConversationRead } from '@/features/communications/server';

/** Moves the caller's personal read cursor for this conversation to now. */

export const dynamic = 'force-dynamic';

export async function POST(_request: NextRequest, context: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await context.params;
  try {
    const user = await getPermittedUser();
    await markConversationRead(user, conversationId);
    return NextResponse.json({ ok: true });
  } catch (error) {
    const result = toActionResult(error);
    return NextResponse.json(result, { status: result.ok ? 200 : 403 });
  }
}
