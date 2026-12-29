import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { canGlobal, getStoresWithPermission } from '@/lib/auth/authorize';
import { getPermittedUser } from '@/lib/auth/session';
import {
  listManageableStores,
  listProviderCatalog,
  listVisibleConnections,
} from '@/features/integrations/server';
import { IntegrationsManager, type IntegrationsNotice } from '@/features/integrations/ui/components/integrations-manager';

export const metadata: Metadata = { title: 'Integrations' };

export default async function IntegrationsPage({
  searchParams,
}: {
  searchParams: Promise<{ connected?: string | string[]; integrationError?: string | string[] }>;
}) {
  const user = await getPermittedUser();
  const canViewBusiness = canGlobal(user, 'integrations.business.view');
  const canViewStores = getStoresWithPermission(user, 'integrations.store.view').length > 0;
  if (!user.isSuperAdmin && !canViewBusiness && !canViewStores) {
    redirect('/overview');
  }

  const params = await searchParams;
  const notice: IntegrationsNotice = params.integrationError
    ? {
        kind: 'error',
        message: Array.isArray(params.integrationError) ? params.integrationError[0] ?? 'Connection failed.' : params.integrationError,
      }
    : params.connected
      ? { kind: 'connected' }
      : null;

  const [providers, connections, manageableStores] = await Promise.all([
    listProviderCatalog(),
    listVisibleConnections(user),
    listManageableStores(user),
  ]);

  return (
    <div className="mx-auto w-full max-w-4xl">
      <PageHeader
        title="Integrations"
        description="Connected external accounts. Business connections work in every store; store connections only in their own store."
      />
      <IntegrationsManager
        providers={providers}
        connections={connections}
        manageableStores={manageableStores}
        canManageBusiness={canGlobal(user, 'integrations.business.manage')}
        activeStoreId={user.activeStoreId}
        notice={notice}
      />
    </div>
  );
}
