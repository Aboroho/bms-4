import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { prisma } from '@/lib/db';
import { McpAuthError } from './errors';

/**
 * Trusted human-identity assertions from the Hermes gateway.
 *
 * The gateway (trusted channel, NOT the model) authenticates the actual
 * Telegram sender, checks the administrator allowlist, and signs a short
 * lived assertion:
 *
 *   base64url(JSON claims) + '.' + base64url(HMAC-SHA256(secret, payloadPart))
 *
 * Claims: { iss, aud, sub (Telegram user id), bmsUserId, iat, exp, jti }
 * (epoch seconds). BMS verifies signature (timing-safe), issuer, audience,
 * expiry, maximum lifetime, and single-use `jti` replay protection backed
 * by the AgentAssertionNonce table. The model can never mint or alter one:
 * it does not hold BMS_AGENT_ASSERTION_SECRET.
 *
 * If Hermes cannot provide this, BMS does not claim Telegram identity is
 * verified — see docs/agents/mcp-server.md.
 */

export const DEFAULT_ASSERTION_ISSUER = 'hermes-gateway';
export const DEFAULT_ASSERTION_AUDIENCE = 'bms-mcp';
const MAX_ASSERTION_LIFETIME_SEC = 300;
const CLOCK_SKEW_SEC = 60;

export type ActorAssertionClaims = {
  iss: string;
  aud: string;
  sub: string;
  bmsUserId: string;
  iat: number;
  exp: number;
  jti: string;
};

function b64urlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

function sign(payloadPart: string, secret: string): string {
  return createHmac('sha256', secret).update(payloadPart, 'utf8').digest('base64url');
}

/**
 * Mint an assertion. Used by tests and as the reference implementation for
 * the Hermes gateway bridge; production minting happens gateway-side.
 */
export function signActorAssertion(
  input: { sub: string; bmsUserId: string; ttlSec?: number },
  secret: string,
  options: { issuer?: string; audience?: string; nowSec?: number } = {},
): string {
  const now = options.nowSec ?? Math.floor(Date.now() / 1000);
  const ttl = Math.min(Math.max(input.ttlSec ?? 120, 1), MAX_ASSERTION_LIFETIME_SEC);
  const claims: ActorAssertionClaims = {
    iss: options.issuer ?? DEFAULT_ASSERTION_ISSUER,
    aud: options.audience ?? DEFAULT_ASSERTION_AUDIENCE,
    sub: input.sub,
    bmsUserId: input.bmsUserId,
    iat: now,
    exp: now + ttl,
    jti: randomUUID(),
  };
  const payloadPart = b64urlEncode(JSON.stringify(claims));
  return `${payloadPart}.${sign(payloadPart, secret)}`;
}

function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

/** Verify structure, signature, issuer/audience, and time window. Throws McpAuthError. */
export function verifyActorAssertion(
  token: string,
  secret: string,
  options: { issuer?: string; audience?: string; nowSec?: number } = {},
): ActorAssertionClaims {
  const parts = token.split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new McpAuthError('UNAUTHENTICATED', 'Malformed identity assertion.', 401);
  }
  const [payloadPart, signature] = parts;
  const expected = sign(payloadPart, secret);
  if (!timingSafeStringEqual(signature, expected)) {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion signature is invalid.', 401);
  }

  let claims: ActorAssertionClaims;
  try {
    claims = JSON.parse(Buffer.from(payloadPart, 'base64url').toString('utf8')) as ActorAssertionClaims;
  } catch {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion payload is unreadable.', 401);
  }

  const issuer = options.issuer ?? DEFAULT_ASSERTION_ISSUER;
  const audience = options.audience ?? DEFAULT_ASSERTION_AUDIENCE;
  const now = options.nowSec ?? Math.floor(Date.now() / 1000);
  if (
    typeof claims?.iss !== 'string' ||
    typeof claims?.aud !== 'string' ||
    typeof claims?.sub !== 'string' ||
    typeof claims?.bmsUserId !== 'string' ||
    typeof claims?.jti !== 'string' ||
    !Number.isFinite(claims?.iat) ||
    !Number.isFinite(claims?.exp)
  ) {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion is missing required claims.', 401);
  }
  if (claims.iss !== issuer || claims.aud !== audience) {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion issuer or audience is not trusted.', 401);
  }
  if (claims.exp - claims.iat > MAX_ASSERTION_LIFETIME_SEC || claims.exp <= claims.iat) {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion lifetime is not acceptable.', 401);
  }
  if (claims.iat > now + CLOCK_SKEW_SEC) {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion is not yet valid.', 401);
  }
  if (claims.exp <= now) {
    throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion has expired.', 401);
  }
  return claims;
}

/**
 * Consume the assertion nonce exactly once (persisted, survives restarts).
 * Opportunistically prunes expired nonces using the expiry index.
 */
export async function consumeAssertionNonce(claims: ActorAssertionClaims): Promise<void> {
  const now = new Date();
  try {
    await prisma.$transaction(async (tx) => {
      await tx.agentAssertionNonce.deleteMany({ where: { expiresAt: { lte: now } } });
      await tx.agentAssertionNonce.create({
        data: { jti: claims.jti.slice(0, 80), expiresAt: new Date(claims.exp * 1000) },
      });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : '';
    if (/unique|duplicate/i.test(message)) {
      throw new McpAuthError('UNAUTHENTICATED', 'Identity assertion has already been used (replay detected).', 401);
    }
    throw error;
  }
}
