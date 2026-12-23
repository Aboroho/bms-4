import 'server-only';

import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { sha256 } from '@/lib/hash';

export { sha256 };
import { prisma } from '@/lib/db';
import { ApiRequestError } from '@/lib/api/http';

const ENCRYPTED_PREFIX = 'bms-ecommerce:v1:';
const TOKEN_PATTERN = /^ec_(?:live|test)_[A-Za-z0-9_-]{43}$/;
const PUBLIC_TRACKING_TOKEN_PATTERN = /^ec_track_[A-Za-z0-9_-]{43}$/;

export type EcommerceApiContext = {
  siteId: string;
  isTest: boolean;
  scopes: ReadonlySet<'read' | 'write' | 'customer'>;
  site: {
    id: string;
    name: string;
    slug: string;
    publicBaseUrl: string | null;
    isActive: boolean;
    logoUrl?: string | null;
    contactEmail?: string | null;
    contactPhone?: string | null;
    seoTitle?: string | null;
    seoDescription?: string | null;
    configuration: {
      orderStoreId: string | null;
      allowLowStockOrders: boolean;
      currency: string;
      codEnabled: boolean;
      guestCheckoutEnabled: boolean;
      catalogMode: 'ALL_ACTIVE' | 'SELECTED';
      preorderMessage: string;
      metaFeedEnabled: boolean;
      metaFeedTitle: string | null;
      metaFeedDescription: string | null;
      trackingWebhookUrl: string | null;
      trackingWebhookSecret: string | null;
    } | null;
    stores: Array<{
      siteId: string;
      storeId: string;
      store: { id: string; name: string; code: string; type: 'STORE' | 'WAREHOUSE'; isActive: boolean };
    }>;
  };
};

function encryptionKey(): Buffer {
  const value = process.env.ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY?.trim();
  if (!value) throw new Error('ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY is required for Ecommerce secret encryption.');
  const decoded = /^[0-9a-fA-F]{64}$/.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (decoded.length !== 32) throw new Error('ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY must encode exactly 32 bytes (64 hex characters or base64).');
  return decoded;
}


export function createApiCredentialSecret(mode: 'live' | 'test' = 'live'): string {
  return `ec_${mode}_${randomBytes(32).toString('base64url')}`;
}

export function encryptEcommerceSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptEcommerceSecret(value: string): string {
  if (!value.startsWith(ENCRYPTED_PREFIX)) {
    throw new Error('Stored Ecommerce secret has an unsupported encryption format.');
  }
  const [ivText, tagText, dataText] = value.slice(ENCRYPTED_PREFIX.length).split('.');
  if (!ivText || !tagText || !dataText) throw new Error('Stored Ecommerce secret is malformed.');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivText, 'base64'));
  decipher.setAuthTag(Buffer.from(tagText, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataText, 'base64')), decipher.final()]).toString('utf8');
}

export function constantTimeSecretEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.length === b.length && timingSafeEqual(a, b);
}

export function readBearerToken(request: Request): string | null {
  const authorization = request.headers.get('authorization');
  const match = authorization?.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

export async function authenticateEcommerceFeedRequest(request: Request): Promise<EcommerceApiContext> {
  const url = new URL(request.url);
  const token = url.searchParams.get('token')?.trim() || request.headers.get('x-ecommerce-feed-token')?.trim() || '';
  if (!/^ec_feed_[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid Ecommerce feed token is required.');
  }
  const site = await prisma.ecommerceSite.findFirst({
    where: { isActive: true, configuration: { is: { feedTokenHash: sha256(token), metaFeedEnabled: true } } },
    include: {
      configuration: true,
      stores: {
        include: { store: { select: { id: true, name: true, code: true, type: true, isActive: true } } },
        orderBy: { store: { name: 'asc' } },
      },
    },
  });
  if (!site || !site.configuration) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid Ecommerce feed token is required.');
  return { siteId: site.id, isTest: false, scopes: new Set(['read']), site };
}

export async function authenticateEcommercePublicTrackingRequest(request: Request): Promise<EcommerceApiContext> {
  const token = request.headers.get('x-ecommerce-public-tracking-key')?.trim() ?? '';
  if (!PUBLIC_TRACKING_TOKEN_PATTERN.test(token)) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid public Ecommerce tracking key is required.');
  }
  const site = await prisma.ecommerceSite.findFirst({
    where: { isActive: true, analyticsConfig: { is: { publicTokenHash: sha256(token) } } },
    include: {
      configuration: true,
      stores: {
        include: { store: { select: { id: true, name: true, code: true, type: true, isActive: true } } },
        orderBy: { store: { name: 'asc' } },
      },
    },
  });
  if (!site || !site.configuration) throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid public Ecommerce tracking key is required.');
  return { siteId: site.id, isTest: false, scopes: new Set(['read', 'write']), site };
}

export async function authenticateEcommerceRequest(request: Request): Promise<EcommerceApiContext> {
  const token = readBearerToken(request);
  if (!token || !TOKEN_PATTERN.test(token)) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid Ecommerce API credential is required.');
  }

  const secretHash = sha256(token);
  const credential = await prisma.ecommerceApiCredential.findUnique({
    where: { secretHash },
    include: {
      site: {
        include: {
          configuration: true,
          stores: {
            include: { store: { select: { id: true, name: true, code: true, type: true, isActive: true } } },
            orderBy: { store: { name: 'asc' } },
          },
        },
      },
    },
  });
  const now = new Date();
  if (
    !credential || credential.revokedAt || (credential.expiresAt && credential.expiresAt <= now) ||
    !credential.site.isActive
  ) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'A valid Ecommerce API credential is required.');
  }

  await prisma.ecommerceApiCredential.updateMany({
    where: { id: credential.id, revokedAt: null },
    data: { lastUsedAt: now },
  });
  const rawScopes = Array.isArray(credential.scopes) ? credential.scopes : [];
  const validScopes = rawScopes.filter((scope): scope is 'read' | 'write' | 'customer' =>
    scope === 'read' || scope === 'write' || scope === 'customer',
  );
  return {
    siteId: credential.siteId,
    isTest: credential.isTest,
    scopes: new Set(validScopes),
    site: credential.site,
  };
}

export function requireEcommerceScope(context: EcommerceApiContext, scope: 'read' | 'write' | 'customer'): void {
  if (context.scopes.has(scope)) return;
  throw new ApiRequestError(403, 'FORBIDDEN', `This API credential does not include the ${scope} scope.`);
}

export function readCustomerToken(request: Request): string | null {
  const token = request.headers.get('x-ecommerce-customer-token')?.trim();
  return token && token.length <= 200 ? token : null;
}
