import { requireUser, getStoreContext } from '@/lib/auth/session';
import { getSettings } from '@/lib/settings';
import { AppShell } from '@/components/layout/app-shell';
import { visibleGroups } from '@/features/auth/ui/navigation';
import { resolveStoreScopes } from '@/lib/auth/store-scopes';
import { unresolvedNotificationCount } from '@/features/notifications/server';

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const user = await requireUser();
  const [context, settings, unread] = await Promise.all([
    getStoreContext(),
    getSettings(),
    unresolvedNotificationCount(user),
  ]);

  const scopes = await resolveStoreScopes(user);
  const groups = visibleGroups(user.permissions, user.isAdministrator, scopes.orderStoreIds.length > 0);
  if (groups.length === 0 && !user.isAdministrator) {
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
      businessName={settings.general.businessName}
      user={{ name: user.name, email: user.email, roleName: user.roleName, image: user.image, isAdministrator: user.isAdministrator }}
      stores={context.stores}
      activeStoreId={context.activeStoreId}
      notificationsUnread={unread}
    >
      {children}
    </AppShell>
  );
}
