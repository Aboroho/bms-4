import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { MetaSettingsPanel } from '@/features/communications/ui/components/meta-settings-panel';
import { getMetaSettingsView, loadPendingMetaCandidates } from '@/features/communications/server';
import { requireActiveStorePermission, requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Meta messaging settings' };

/**
 * Dedicated Meta messaging settings, store-scoped to the active store.
 *
 * The guard order is the existing convention: authenticate, then require
 * `meta.settings.view` in the ACTIVE store — the page never shows another
 * store's accounts. `?connect=1` renders the Page-selection step after the
 * OAuth callback set the encrypted pending cookie; `?metaError=…` surfaces a
 * connection failure from the OAuth routes.
 */
export default async function MetaSettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requirePermission('meta.settings.view');
  const { storeId } = requireActiveStorePermission(user, 'meta.settings.view');
  const params = await searchParams;
  const first = (key: string) => (Array.isArray(params[key]) ? params[key]?.[0] : params[key]) ?? '';

  const canManage = (() => {
    try {
      requireActiveStorePermission(user, 'meta.settings.manage');
      return true;
    } catch {
      return false;
    }
  })();

  const view = await getMetaSettingsView(storeId);
  const pendingLoad = first('connect') === '1' ? await loadPendingMetaCandidates(storeId) : null;
  const metaError = first('metaError') || null;

  return (
    <div className="space-y-5">
      <PageHeader
        title="Meta messaging"
        description="Connect this store's Facebook Pages, Instagram accounts and WhatsApp numbers, register the webhooks in your Meta Developer App, and review credential and webhook health separately. Staff read and reply in the BMS inbox; Meta Business Suite remains an optional external destination."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Meta messaging' }]}
      />
      <SectionTabs
        label="Settings sections"
        items={[
          { href: '/settings/general', label: 'General' },
          { href: '/order/delivery_charge', label: 'Delivery' },
          { href: '/catalogue/setting', label: 'Catalogue' },
          { href: '/settings/courier', label: 'Courier' },
          { href: '/settings/printing', label: 'Printing' },
          { href: '/settings/meta', label: 'Meta' },
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
        ]}
      />
      <MetaSettingsPanel
        storeId={storeId}
        canManage={canManage}
        appConfigured={view.appConfigured}
        missingEnv={view.missingEnv}
        encryptionReady={view.encryptionReady}
        graphApiVersion={view.graphApiVersion}
        oauthAvailable={view.oauthAvailable}
        webhook={{ callbackUrl: view.webhook.callbackUrl, path: view.webhook.path, warnings: view.webhook.warnings }}
        webhookVerifiedAt={view.webhookVerifiedAt}
        webhookDelivery={view.webhookDelivery}
        accounts={view.accounts}
        pendingLoad={pendingLoad}
        initialError={metaError}
      />
    </div>
  );
}
