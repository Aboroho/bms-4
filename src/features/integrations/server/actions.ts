'use server';

import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';

import { globalAction, storeAction } from '@/lib/action-guard';
import { getPermittedUser } from '@/lib/auth/session';
import { toActionResult, ok, ValidationError, type ActionResult } from '@/lib/errors';
import { INTEGRATION_OAUTH_STATE_COOKIE, beginProviderConnect } from '../application/oauth';
import type { IntegrationServiceId } from '../domain/types';
import {
  clearProviderCredentials,
  saveProviderCredentials,
  testProviderConfiguration,
  type ProviderConfigurationTest,
  type ProviderCredentialView,
} from '../application/credentials';
import {
  disconnectConnection,
  testConnection,
  type TestConnectionResult,
} from '../application/connections';
import {
  beginBusinessConnectSchema,
  beginStoreConnectSchema,
  connectionIdSchema,
  providerCredentialsSchema,
  saveProviderCredentialsSchema,
} from '../schemas/integrations.schema';

/**
 * Integration server actions.
 *
 * Guard order follows the platform convention (auth → scope permission →
 * parse → target-store recheck → command). Super-Administrator-only
 * credential actions cannot use a permission-key guard (the flag is not a
 * permission), so they run through `getPermittedUser` and re-enforce
 * `isSuperAdmin` inside the command — a Global Administrator holding every
 * permission key still cannot pass.
 *
 * Begin-connect actions set the OAuth state cookie and return the provider
 * authorization URL; the browser navigates to it (full-page redirect).
 */

function stateCookieSecure(): boolean {
  const base = process.env.BETTER_AUTH_URL?.trim() ?? '';
  return base.startsWith('https://') || process.env.NODE_ENV === 'production';
}

async function setStateCookie(state: string, maxAgeSec: number): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(INTEGRATION_OAUTH_STATE_COOKIE, state, {
    httpOnly: true,
    sameSite: 'lax',
    secure: stateCookieSecure(),
    path: '/',
    maxAge: maxAgeSec,
  });
}

export const beginBusinessConnectAction = globalAction(
  {
    permissions: ['integrations.business.manage'],
    schema: beginBusinessConnectSchema,
    module: 'integrations',
    action: 'INTEGRATION_CONNECT_BUSINESS_BEGIN',
    entityType: 'IntegrationConnection',
  },
  async ({ input, user }) => {
    const started = await beginProviderConnect(user, {
      provider: input.provider,
      serviceId: input.serviceId as IntegrationServiceId,
      scopeType: 'BUSINESS',
      storeId: null,
    });
    await setStateCookie(started.state, started.cookieMaxAgeSec);
    return { authorizeUrl: started.authorizeUrl };
  },
);

export const beginStoreConnectAction = storeAction(
  {
    permissions: ['integrations.store.manage'],
    schema: beginStoreConnectSchema,
    module: 'integrations',
    action: 'INTEGRATION_CONNECT_STORE_BEGIN',
    entityType: 'IntegrationConnection',
    targetStoreFromInput: (input) => input.storeId,
  },
  async ({ input, user }) => {
    const started = await beginProviderConnect(user, {
      provider: input.provider,
      serviceId: input.serviceId as IntegrationServiceId,
      scopeType: 'STORE',
      storeId: input.storeId,
    });
    await setStateCookie(started.state, started.cookieMaxAgeSec);
    return { authorizeUrl: started.authorizeUrl };
  },
);

/**
 * Reauthorization: the target connection's own scope decides the permission,
 * which is only known after loading the record — enforced inside the command.
 */
export async function beginReauthorizeAction(rawInput: unknown): Promise<ActionResult<{ authorizeUrl: string }>> {
  try {
    const user = await getPermittedUser();
    const parsed = connectionIdSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A connection is required to reauthorize.');
    const started = await beginProviderConnect(user, {
      scopeType: 'BUSINESS',
      connectionId: parsed.data.connectionId,
    });
    await setStateCookie(started.state, started.cookieMaxAgeSec);
    return ok({ authorizeUrl: started.authorizeUrl });
  } catch (error) {
    return toActionResult(error);
  }
}

export async function testIntegrationConnectionAction(rawInput: unknown): Promise<ActionResult<TestConnectionResult>> {
  try {
    const user = await getPermittedUser();
    const parsed = connectionIdSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A connection is required to test.');
    const result = await testConnection(user, parsed.data.connectionId);
    revalidatePath('/integrations');
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function disconnectIntegrationConnectionAction(rawInput: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await getPermittedUser();
    const parsed = connectionIdSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A connection is required to disconnect.');
    await disconnectConnection(user, parsed.data.connectionId);
    revalidatePath('/integrations');
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function saveProviderCredentialsAction(rawInput: unknown): Promise<ActionResult<ProviderCredentialView>> {
  try {
    const user = await getPermittedUser();
    const parsed = saveProviderCredentialsSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('Please fix the highlighted credential fields.');
    const view = await saveProviderCredentials(user, parsed.data.provider, parsed.data.values);
    revalidatePath('/admin/integration-credentials');
    return ok(view);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function clearProviderCredentialsAction(rawInput: unknown): Promise<ActionResult<undefined>> {
  try {
    const user = await getPermittedUser();
    const parsed = providerCredentialsSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A provider is required.');
    await clearProviderCredentials(user, parsed.data.provider);
    revalidatePath('/admin/integration-credentials');
    return ok(undefined);
  } catch (error) {
    return toActionResult(error);
  }
}

export async function testProviderCredentialsAction(rawInput: unknown): Promise<ActionResult<ProviderConfigurationTest>> {
  try {
    const user = await getPermittedUser();
    const parsed = providerCredentialsSchema.safeParse(rawInput);
    if (!parsed.success) throw new ValidationError('A provider is required.');
    const result = await testProviderConfiguration(user, parsed.data.provider);
    return ok(result);
  } catch (error) {
    return toActionResult(error);
  }
}
