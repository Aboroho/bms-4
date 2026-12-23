import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import type { SessionUser } from '@/lib/auth/session';
import { communicationStoreIdsFor } from '../queries/meta-settings';

/**
 * Moves the current user's read cursor for one conversation to now. Viewing
 * is enough — a read marker is personal, harmless and never touches other
 * users' state. The conversation must belong to a store where the user holds
 * `communications.history.view`.
 */
export async function markConversationRead(user: SessionUser, conversationId: string): Promise<void> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    select: { id: true, account: { select: { storeId: true } } },
  });
  if (!conversation) throw new NotFoundError('Conversation');
  const storeIds = await communicationStoreIdsFor(user, 'communications.history.view');
  if (!storeIds.includes(conversation.account.storeId)) {
    throw new NotFoundError('Conversation');
  }
  const now = new Date();
  await prisma.communicationReadState.upsert({
    where: { conversationId_userId: { conversationId: conversation.id, userId: user.id } },
    update: { lastReadAt: now },
    create: { conversationId: conversation.id, userId: user.id, lastReadAt: now },
  });
}
