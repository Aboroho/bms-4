import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { PageHeader } from '@/components/shared/page-header';
import { getPermittedUser } from '@/lib/auth/session';
import { listProviderCredentialViews } from '@/features/integrations/server';
import { IntegrationCredentialsManager } from '@/features/integrations/ui/components/integration-credentials-manager';

export const metadata: Metadata = { title: 'Integration credentials' };

/**
 * Platform credential administration. Super Administrator only — enforced
 * here (page), in `listProviderCredentialViews`, and in every mutation.
 * Navigation visibility is never the security boundary.
 */
export default async function IntegrationCredentialsPage() {
  const user = await getPermittedUser();
  if (!user.isSuperAdmin) {
    redirect('/overview');
  }
  const views = await listProviderCredentialViews(user);

  return (
    <div className="mx-auto w-full max-w-3xl">
      <PageHeader
        title="Integration credentials"
        description="Application-level credentials each provider uses to connect accounts. Only Super Administrators can change these."
      />
      <IntegrationCredentialsManager views={views} />
    </div>
  );
}
