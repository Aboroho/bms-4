import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { loadUser, type SessionUser } from '@/lib/auth/session';
import { consumeAssertionNonce, verifyActorAssertion } from './assertion';
import { McpAuthError } from './errors';

/**
 * MCP request authentication.
 *
 * Two independent credentials, never conflated:
 *  1. Service credential (Hermes → BMS): `Authorization: Bearer <key>` or
 *     `x-bms-agent-token`, compared in constant time against
 *     `BMS_AGENT_API_KEY` (plus `BMS_AGENT_API_KEY_PREVIOUS` during rotation).
 *     Compared as SHA-256 digests so length differences leak nothing.
 *  2. Human identity assertion (gateway-signed, see assertion.ts): proves
 *     WHICH administrator is acting. Without it the effective actor is the
 *     configured agent service user (`BMS_AGENT_USER_ID`), which can read
 *     and propose but can never approve/execute (enforced in the tool layer
 *     and again in the approval engine).
 *
 * Secrets never enter logs; failures return stable codes only.
 */

export type McpActorContext = {
  actor: SessionUser;
  actorKind: 'AGENT_SERVICE' | 'HUMAN';
  /** Verified Telegram user id when a human assertion was presented. */
  telegramUserId: string | null;
  correlationId: string;
};

export const ASSERTION_HEADER = 'x-bms-actor-assertion';

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

function tokenMatches(candidate: string, configured: string): boolean {
  return timingSafeEqual(digest(candidate), digest(configured));
}

export function serviceTokenAccepted(candidate: string | null, env: Record<string, string | undefined> = process.env): boolean {
  if (!candidate) return false;
  const keys = [env.BMS_AGENT_API_KEY, env.BMS_AGENT_API_KEY_PREVIOUS].filter(
    (key): key is string => Boolean(key && key.trim()),
  );
  if (keys.length === 0) return false;
  return keys.some((key) => tokenMatches(candidate.trim(), key.trim()));
}

export function extractServiceToken(headers: Headers): string | null {
  const authorization = headers.get('authorization');
  if (authorization?.toLowerCase().startsWith('bearer ')) {
    return authorization.slice(7).trim() || null;
  }
  return headers.get('x-bms-agent-token')?.trim() || null;
}

export async function authenticateMcpRequest(
  headers: Headers,
  env: Record<string, string | undefined> = process.env,
): Promise<McpActorContext> {
  const correlationId = headers.get('x-request-id')?.trim().slice(0, 80) || randomUUID();

  if (!env.BMS_AGENT_API_KEY?.trim()) {
    throw new McpAuthError('INTERNAL_ERROR', 'The MCP endpoint is disabled: BMS_AGENT_API_KEY is not configured.', 503);
  }
  if (!serviceTokenAccepted(extractServiceToken(headers), env)) {
    throw new McpAuthError('UNAUTHENTICATED', 'A valid BMS agent service credential is required.', 401);
  }

  const assertion = headers.get(ASSERTION_HEADER)?.trim();
  if (assertion) {
    const secret = env.BMS_AGENT_ASSERTION_SECRET?.trim();
    if (!secret) {
      throw new McpAuthError('UNAUTHENTICATED', 'Identity assertions are not enabled on this deployment.', 401);
    }
    const claims = verifyActorAssertion(assertion, secret, {
      issuer: env.BMS_AGENT_ASSERTION_ISSUER?.trim() || undefined,
      audience: env.BMS_AGENT_ASSERTION_AUDIENCE?.trim() || undefined,
    });
    await consumeAssertionNonce(claims);
    const actor = await loadUser(claims.bmsUserId);
    if (!actor) {
      throw new McpAuthError('UNAUTHENTICATED', 'The asserted BMS user does not exist or is inactive.', 401);
    }
    return { actor, actorKind: 'HUMAN', telegramUserId: claims.sub, correlationId };
  }

  const agentUserId = env.BMS_AGENT_USER_ID?.trim();
  if (!agentUserId) {
    throw new McpAuthError(
      'INTERNAL_ERROR',
      'The MCP endpoint is not configured: BMS_AGENT_USER_ID (agent service user) is missing.',
      503,
    );
  }
  const actor = await loadUser(agentUserId);
  if (!actor) {
    throw new McpAuthError('INTERNAL_ERROR', 'The configured MCP agent service user does not exist or is inactive.', 503);
  }
  return { actor, actorKind: 'AGENT_SERVICE', telegramUserId: null, correlationId };
}

/**
 * Fixed-window rate limiting per actor (in-memory, per instance). The
 * deployment is a single BMS instance; the limit is a abuse brake, not a
 * distributed quota. Limit: BMS_MCP_RATE_LIMIT_PER_MINUTE (default 120).
 */
const buckets = new Map<string, number[]>();

export function checkMcpRateLimit(
  actorKey: string,
  env: Record<string, string | undefined> = process.env,
  now: number = Date.now(),
): boolean {
  const parsed = Number.parseInt(env.BMS_MCP_RATE_LIMIT_PER_MINUTE ?? '', 10);
  const limit = Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 10_000) : 120;
  const windowStart = now - 60_000;
  const recent = (buckets.get(actorKey) ?? []).filter((t) => t > windowStart);
  if (recent.length >= limit) {
    buckets.set(actorKey, recent);
    return false;
  }
  recent.push(now);
  buckets.set(actorKey, recent);
  if (buckets.size > 1000) {
    for (const [key, stamps] of buckets) {
      if (stamps.every((t) => t <= windowStart)) buckets.delete(key);
    }
  }
  return true;
}
