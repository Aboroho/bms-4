import { recordActivity } from '@/lib/activity';
import type { SessionUser } from '@/lib/auth/session';
import type { Tx } from '@/lib/db';
import type { IntegrationScope } from '../domain/types';

/**
 * Integration lifecycle auditing through the shared activity log. Only safe
 * metadata is recorded (provider, ids, scope, operation, result) — never
 * credential values, tokens, or authorization codes.
 */
export type IntegrationAuditInput = {
  action: string;
  entityType: 'IntegrationConnection' | 'IntegrationProviderCredential';
  entityId?: string | null;
  provider: string;
  /** The single service the connection authorizes (e.g. Google Drive `storage`). */
  serviceId?: string | null;
  connectionId?: string | null;
  scopeType?: IntegrationScope | null;
  storeId?: string | null;
  operation: string;
  result: 'SUCCESS' | 'FAILURE';
  message?: string | null;
};

export async function recordIntegrationActivity(
  tx: Tx,
  user: SessionUser | null,
  input: IntegrationAuditInput,
): Promise<void> {
  await recordActivity(tx, user, {
    module: 'integrations',
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? input.connectionId ?? null,
    storeId: input.storeId ?? null,
    reason: input.message ?? null,
    metadata: {
      provider: input.provider,
      serviceId: input.serviceId ?? null,
      connectionId: input.connectionId ?? null,
      scopeType: input.scopeType ?? null,
      operation: input.operation,
      result: input.result,
    },
  });
}
