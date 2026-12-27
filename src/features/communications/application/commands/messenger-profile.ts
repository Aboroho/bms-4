import 'server-only';

import { prisma } from '@/lib/db';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import type { SessionUser } from '@/lib/auth/session';
import { decryptAccessToken } from '../../infrastructure/credential-store';
import { metaGraphApiVersion } from '../../infrastructure/meta-config';
import {
  createMetaGraphClient,
  type MetaGraphClient,
  type MessengerUserProfile,
} from '../../infrastructure/meta-graph';

/**
 * Messenger customer profile-name lookup (User Profile API).
 *
 * Behaviour contract:
 *  - AUTOMATIC: exactly once, triggered by the first newly stored INBOUND
 *    Messenger message of a conversation (see process-meta-webhook). The
 *    attempt is claimed atomically (NOT_ATTEMPTED → IN_PROGRESS) BEFORE any
 *    network call, outside the webhook transaction; the Graph request runs
 *    after the message transaction commits. A refusal, an empty profile, or
 *    a transport failure is persisted as FAILED and NEVER retried
 *    automatically — later messages do not re-ask Meta.
 *  - MANUAL (desktop context panel): an explicit staff retry may re-claim a
 *    FAILED attempt, or an IN_PROGRESS attempt left stale by a crash, with
 *    the same atomic claim — two simultaneous clicks cannot both fetch.
 *
 * Names come only from Meta's first_name/last_name (combined) or its full
 * `name` field. Messenger has no username field, so `username` is never
 * touched. Nothing is fabricated from the PSID, and a BMS customer name is
 * never substituted for a missing Facebook profile name. Access requires
 * the app's Business Asset User Profile Access approval; without it Meta
 * refuses or returns no fields — that outcome is recorded, not retried, and
 * never fails message processing.
 *
 * Stored failure notes are safe/truncated (Meta error code + message) —
 * access tokens and raw Graph responses are never persisted here.
 */

/** An IN_PROGRESS claim older than this is treated as crashed and reclaimable by a manual retry. */
const STALE_CLAIM_MS = 60_000;

export type MessengerProfileRetryResult =
  | { outcome: 'updated'; displayName: string }
  | { outcome: 'already-present'; displayName: string }
  | { outcome: 'in-progress'; message: string }
  | { outcome: 'unavailable'; message: string }
  | { outcome: 'error'; message: string };

function usableName(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : null;
}

/** Combines Meta's name parts into one display name (null when Meta gave none). */
export function combineMessengerProfileName(profile: MessengerUserProfile): string | null {
  const parts = [usableName(profile.firstName), usableName(profile.lastName)].filter((part): part is string => part !== null);
  const combined = parts.length > 0 ? parts.join(' ') : usableName(profile.name);
  return combined ? combined.slice(0, 200) : null;
}

/** Safe, truncated failure note for an identity row — never contains the token. */
function safeLookupError(error: unknown): string {
  const graphError = (error as { metaGraphError?: { message: string; code: number | null } })?.metaGraphError;
  if (graphError) {
    const code = graphError.code !== null ? ` (Meta code ${graphError.code})` : '';
    return `Meta refused the profile lookup${code}: ${graphError.message}`.slice(0, 300);
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return 'The profile lookup timed out before Meta responded.';
  }
  return `The profile lookup failed: ${error instanceof Error ? error.message : 'unknown error'}`.slice(0, 300);
}

/** Where-criteria shared by both claims: the identity must still have no usable display name. */
const NO_DISPLAY_NAME = [{ displayName: null }, { displayName: '' }] as const;

/**
 * Runs one claimed attempt: calls Meta, then persists the outcome. The caller
 * MUST already own the claim (status IN_PROGRESS) — this function is the only
 * place that transitions IN_PROGRESS → SUCCEEDED/FAILED.
 */
async function runClaimedAttempt(params: {
  identityId: string;
  psid: string;
  pageAccessToken: string;
  graph: MetaGraphClient;
}): Promise<MessengerProfileRetryResult> {
  try {
    const profile = await params.graph.fetchMessengerUserProfile({
      psid: params.psid,
      pageAccessToken: params.pageAccessToken,
    });
    const displayName = combineMessengerProfileName(profile);
    if (!displayName) {
      const message = 'Meta returned no public profile name for this customer (the app may lack Business Asset User Profile Access, or the profile is unavailable).';
      await prisma.communicationIdentity.update({
        where: { id: params.identityId },
        data: { profileLookupStatus: 'FAILED', profileLookupError: message.slice(0, 300) },
      });
      return { outcome: 'unavailable', message };
    }
    await prisma.communicationIdentity.update({
      where: { id: params.identityId },
      data: { displayName, profileLookupStatus: 'SUCCEEDED', profileLookupError: null },
    });
    return { outcome: 'updated', displayName };
  } catch (error) {
    const detail = safeLookupError(error);
    await prisma.communicationIdentity.update({
      where: { id: params.identityId },
      data: { profileLookupStatus: 'FAILED', profileLookupError: detail },
    });
    return { outcome: 'error', message: detail };
  }
}

/** Decrypts a stored Page token for a profile attempt; null when unusable. */
function decryptPageToken(encryptedAccessToken: string | null): string | null {
  if (!encryptedAccessToken) return null;
  try {
    const token = decryptAccessToken(encryptedAccessToken);
    return token && token.trim().length > 0 ? token : null;
  } catch {
    return null;
  }
}

/**
 * The automatic one-time attempt, fired (best-effort) after the first inbound
 * Messenger message of a conversation has committed. Every gate is re-checked
 * here so a stale trigger can never fetch: Messenger account, connected, a
 * decryptable Page token, no display name yet, and status NOT_ATTEMPTED
 * (claimed atomically — concurrent deliveries fetch at most once).
 */
export async function maybeFetchMessengerProfileAfterFirstMessage(
  identityId: string,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<{ claimed: boolean; outcome: 'updated' | 'unavailable' | 'error' | 'skipped' }> {
  const identity = await prisma.communicationIdentity.findUnique({
    where: { id: identityId },
    select: {
      id: true,
      externalUserId: true,
      displayName: true,
      profileLookupStatus: true,
      account: { select: { platform: true, connectionStatus: true, encryptedAccessToken: true } },
    },
  });
  if (!identity) return { claimed: false, outcome: 'skipped' };
  if (identity.account.platform !== 'MESSENGER') return { claimed: false, outcome: 'skipped' };
  if (identity.account.connectionStatus !== 'CONNECTED') return { claimed: false, outcome: 'skipped' };
  if (usableName(identity.displayName)) return { claimed: false, outcome: 'skipped' };
  if (identity.profileLookupStatus !== 'NOT_ATTEMPTED') return { claimed: false, outcome: 'skipped' };
  const token = decryptPageToken(identity.account.encryptedAccessToken);
  if (!token) return { claimed: false, outcome: 'skipped' };

  const claimed = await prisma.communicationIdentity.updateMany({
    where: { id: identity.id, profileLookupStatus: 'NOT_ATTEMPTED', OR: [...NO_DISPLAY_NAME] },
    data: { profileLookupStatus: 'IN_PROGRESS', profileLookupAttemptedAt: new Date(), profileLookupError: null },
  });
  if (claimed.count !== 1) return { claimed: false, outcome: 'skipped' };

  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  const result = await runClaimedAttempt({
    identityId: identity.id,
    psid: identity.externalUserId,
    pageAccessToken: token,
    graph,
  });
  // runClaimedAttempt only ever resolves to updated/unavailable/error here.
  const outcome = result.outcome === 'updated' ? 'updated' : result.outcome === 'unavailable' ? 'unavailable' : 'error';
  return { claimed: true, outcome };
}

/**
 * Manual retry from the desktop conversation context panel. Server-side
 * enforcement is independent of the UI: the conversation and its connected
 * account are resolved here, `communications.history.view` is required in the
 * account's own store, the platform must be Messenger, the identity must
 * still have no display name, and the account must be connected with a
 * decryptable token. A FAILED automatic attempt (or a stale IN_PROGRESS left
 * by a crash) may be re-claimed; a live IN_PROGRESS or a second simultaneous
 * click reports "in progress" without issuing another Graph request.
 */
export async function retryMessengerProfileLookup(
  actor: SessionUser,
  conversationId: string,
  options: { graphClient?: MetaGraphClient } = {},
): Promise<MessengerProfileRetryResult> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: conversationId },
    select: {
      id: true,
      account: { select: { platform: true, connectionStatus: true, encryptedAccessToken: true, storeId: true } },
      identity: { select: { id: true, externalUserId: true, displayName: true } },
    },
  });
  if (!conversation) throw new NotFoundError('Conversation');
  requireResourceStorePermission(actor, conversation.account.storeId, 'communications.history.view');

  if (conversation.account.platform !== 'MESSENGER') {
    throw new ValidationError('Customer name lookup is only available for Facebook Messenger conversations.');
  }
  const existingName = usableName(conversation.identity.displayName);
  if (existingName) return { outcome: 'already-present', displayName: existingName };
  if (conversation.account.connectionStatus !== 'CONNECTED') {
    throw new ValidationError('Reconnect the Facebook Page account before retrying the customer name lookup.');
  }
  const token = decryptPageToken(conversation.account.encryptedAccessToken);
  if (!token) {
    throw new ValidationError('The connected account has no usable stored credentials, so the name lookup cannot run. Reconnect the account first.');
  }

  const staleBefore = new Date(Date.now() - STALE_CLAIM_MS);
  const claimed = await prisma.communicationIdentity.updateMany({
    where: {
      id: conversation.identity.id,
      OR: [...NO_DISPLAY_NAME],
      AND: [
        {
          OR: [
            { profileLookupStatus: { in: ['NOT_ATTEMPTED', 'FAILED'] as const } },
            {
              profileLookupStatus: 'IN_PROGRESS',
              OR: [{ profileLookupAttemptedAt: { lt: staleBefore } }, { profileLookupAttemptedAt: null }],
            },
          ],
        },
      ],
    },
    data: { profileLookupStatus: 'IN_PROGRESS', profileLookupAttemptedAt: new Date(), profileLookupError: null },
  });
  if (claimed.count !== 1) {
    return { outcome: 'in-progress', message: 'A customer name lookup is already running for this conversation. Please wait a moment and try again.' };
  }

  const graph = options.graphClient ?? createMetaGraphClient(metaGraphApiVersion());
  return runClaimedAttempt({
    identityId: conversation.identity.id,
    psid: conversation.identity.externalUserId,
    pageAccessToken: token,
    graph,
  });
}
