import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { ChangePasswordForm } from '@/features/auth/ui/components//change-password-form';
import { THEME } from '@/lib/theme';
import { permissionLabel } from '@/lib/permissions';
import { can } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { requireUser } from '@/lib/auth/session';

export const metadata: Metadata = { title: 'My profile' };

export default async function ProfilePage({ searchParams }: { searchParams: Promise<{ forcePassword?: string }> }) {
  const user = await requireUser();
  const params = await searchParams;
  const forced = user.mustChangePassword || params.forcePassword === '1';
  const permissions = Array.from(new Set([...user.globalPermissions, ...user.storeRoles.flatMap((role) => [...role.permissions])])).sort((a, b) => permissionLabel(a).localeCompare(permissionLabel(b)));

  return (
    <div className="space-y-6">
      <PageHeader title="My profile" description="Your account details, access level and password." breadcrumbs={[{ label: 'Profile' }]} />
      {forced ? <ChangePasswordForm forced /> : null}
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Account</CardTitle>
            <CardDescription>Managed by an administrator.</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm">
            <DetailRow label="Name" value={user.name} />
            <Separator />
            <DetailRow label="Email" value={user.email} />
            <Separator />
            <DetailRow label="Username" value={user.username} />
            <Separator />
            <DetailRow label="Phone" value={user.phone ?? '—'} />
            <Separator />
            <DetailRow label="Role" value={<Badge variant={user.isSuperAdmin ? 'default' : 'secondary'}>{[user.globalRoleName, ...user.storeRoles.map((role) => role.roleName)].filter(Boolean).join(' · ') || '—'}</Badge>} />
            <Separator />
            <DetailRow label="Store access" value={user.isSuperAdmin ? 'All stores' : `${assignedStoreIds(user).length} store(s)`} />
            <Separator />
            <DetailRow label="Theme" value={THEME.options.find((option) => option.value === user.themePreference)?.label ?? 'Follow device setting'} />
          </CardContent>
        </Card>
        {!forced ? (
          <Card>
            <CardHeader>
              <CardTitle>Password</CardTitle>
              <CardDescription>Changing your password signs out other sessions.</CardDescription>
            </CardHeader>
            <CardContent>
              <ChangePasswordForm />
            </CardContent>
          </Card>
        ) : null}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>Permissions</CardTitle>
          <CardDescription>{user.isSuperAdmin ? 'Administrators can use every feature.' : `${permissions.length} permission(s) granted by your role.`}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-1.5">
          {permissions.length === 0 ? <p className="text-sm text-muted-foreground">No explicit permissions.</p> : null}
          {permissions.map((permission) => (
            <Badge key={permission} variant="outline" className="text-xs" title={permission}>
              {permissionLabel(permission)}
            </Badge>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="text-muted-foreground">{label}</span>
      <span className="text-right font-medium">{value}</span>
    </div>
  );
}
