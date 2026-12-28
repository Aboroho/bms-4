
import type { Metadata } from 'next';

import { getDashboardBranding } from '@/lib/settings';
import { dashboardMetadata } from '@/lib/branding';
import { AppShell } from '@/components/layout/app-shell';
import { visibleGroups } from '@/features/auth/ui/navigation';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { unresolvedNotificationCount } from '@/features/notifications/server';
import { requireUser, getStoreContext } from '@/lib/auth/session';

/**
 * Everything in this segment is session- and database-backed (current
 * user, store context, branding settings, notification counts), so it
 * renders dynamically on every request. Declaring it explicitly also
 * stops `next build` from executing this layout/generateMetadata during
 * its static-generation attempt — which previously queried PostgreSQL at
 * build time (unreachable through the Docker builder's placeholder
 * DATABASE_URL) even though every page here was already dynamic.
 */
export const dynamic = 'force-dynamic';

/**
 * Dashboard-segment metadata: page titles use the configured business name
 * (`Orders · Tasnim`), as do the application name and favicon. Scoped to
 * this segment so public routes never pay for the settings read.
 */
export async function generateMetadata(): Promise<Metadata> {
  return dashboardMetadata(await getDashboardBranding());
}

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [context, branding, unread] = await Promise.all([
    getStoreContext(),
    getDashboardBranding(),
    unresolvedNotificationCount(user),
  ]);

  const scopes = await resolveStoreScopes(user);
  // Spec 11: the nav is built from the Global Role keys plus the active Store
  // Role keys; aggregate-read pages also light up from any assigned store.
  const activeStorePermissions = user.storeRoles.find((role) => role.storeId === user.activeStoreId)?.permissions ?? new Set();
  const anyStorePermissions = new Set(user.storeRoles.flatMap((role) => [...role.permissions]));
  const navPermissions = new Set([...user.globalPermissions, ...activeStorePermissions]);
  const groups = visibleGroups(navPermissions, user.isSuperAdmin, scopes.orderStoreIds.length > 0, anyStorePermissions);
  if (groups.length === 0 && !user.isSuperAdmin) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center px-4 py-10 text-center">
        <h1 className="text-lg font-semibold">No access assigned</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          Your role does not include any screens yet. Ask an administrator to review your permissions.
        </p>
      </main>
    );
  }

  return (
    <AppShell
      groups={groups}
      branding={branding}
      user={{
        id: user.id,
        name: user.name,
        email: user.email,
        roleName: [user.globalRoleName, user.storeRoles.find((role) => role.storeId === user.activeStoreId)?.roleName].filter(Boolean).join(' · '),
        image: user.image,
        isSuperAdmin: user.isSuperAdmin,
      }}
      stores={context.stores}
      activeStoreId={context.activeStoreId}
      notificationsUnread={unread}
      // The staff cart exists only for users with at least one store they may
      // create orders from; it is never bound to the currently selected store.
      cartEnabled={scopes.orderStoreIds.length > 0}
    >
      {children}
    </AppShell>
  );
}
