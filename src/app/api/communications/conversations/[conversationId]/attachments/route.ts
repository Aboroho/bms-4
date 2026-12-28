import { NextResponse, type NextRequest } from 'next/server';

import { getPermittedUser } from '@/lib/auth/session';
import { toActionResult } from '@/lib/errors';
import { stageConversationAttachment } from '@/features/communications/server';
import { OPERATIONAL_MAX_ATTACHMENT_BYTES } from '@/features/communications/domain/attachment-policy';

/**
 * Dedicated chat-attachment upload (NOT the generic /api/uploads flow):
 * the conversation is resolved and authorized server-side
 * (`communications.send` in the account’s own store — a client-supplied
 * store id is never read), the real content type is sniffed from magic
 * bytes, platform limits apply, and the file is staged bound to the
 * uploading user + conversation. Returns the opaque staging handle the
 * composer passes to the send action.
 */

export const dynamic = 'force-dynamic';

const STATUS_BY_CODE: Record<string, number> = {
  VALIDATION: 400,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  UNAUTHORIZED: 401,
};

export async function POST(request: NextRequest, context: { params: Promise<{ conversationId: string }> }) {
  const { conversationId } = await context.params;
  try {
    const user = await getPermittedUser();
    // Reject by declared length BEFORE formData() buffers the whole multipart
    // body in memory (the authoritative per-file cap is re-checked after
    // parsing and again in the staging command). +1 MiB covers boundaries.
    const declaredLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > OPERATIONAL_MAX_ATTACHMENT_BYTES + 1024 * 1024) {
      return NextResponse.json(
        {
          ok: false,
          error: `Attachments are limited to ${Math.round(OPERATIONAL_MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB in the chat.`,
          code: 'VALIDATION',
        },
        { status: 413 },
      );
    }
    const formData = await request.formData().catch(() => null);
    const file = formData?.get('file');
    if (!(file instanceof File)) {
      return NextResponse.json({ ok: false, error: 'No file was provided.', code: 'VALIDATION' }, { status: 400 });
    }
    if (file.size > OPERATIONAL_MAX_ATTACHMENT_BYTES) {
      return NextResponse.json(
        {
          ok: false,
          error: `This file is ${(file.size / (1024 * 1024)).toFixed(1)}MB — attachments are limited to ${Math.round(OPERATIONAL_MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB in the chat.`,
          code: 'VALIDATION',
        },
        { status: 413 },
      );
    }
    const bytes = Buffer.from(await file.arrayBuffer());
    const staged = await stageConversationAttachment(user, {
      conversationId,
      bytes,
      filename: file.name || 'file',
    });
    return NextResponse.json({ ok: true, data: staged });
  } catch (error) {
    const result = toActionResult(error);
    const status = STATUS_BY_CODE[result.code ?? ''] ?? 400;
    return NextResponse.json(result, { status });
  }
}
