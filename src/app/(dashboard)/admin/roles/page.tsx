import type { Metadata } from 'next';
import { requirePermission } from '@/lib/auth/session';
import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { RoleEditor } from '@/features/admin/ui/components//role-editor';
import { listRoles } from '@/features/admin/service';
import { PERMISSIONS } from '@/lib/permissions';

export const metadata: Metadata = { title: 'Roles & permissions' };

export default async function RolesPage() {
  const user = await requirePermission('roles.manage');
  const roles = await listRoles();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Roles & permissions"
        description="Permissions are explicit and additive. The internal order status override is assignable to a role and always requires an audited reason."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Roles' }]}
      />
      <SectionTabs
        label="Administration sections"
        items={[
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
          { href: '/admin/employees', label: 'Employees' },
          { href: '/settings/general', label: 'Settings' },
        ]}
      />
      <RoleEditor
        roles={roles.map((role) => ({
          id: role.id,
          name: role.name,
          description: role.description,
          isAdministrator: role.isAdministrator,
          isSystem: role.isSystem,
          version: role.version,
          users: role._count.users,
          permissions: role.rolePermissions.map((entry) => entry.permission.key),
        }))}
        permissions={PERMISSIONS.map((permission) => ({ key: permission.key, label: permission.label, group: permission.group, adminOnly: permission.adminOnly }))}
        canManage={user.isAdministrator || user.permissions.has('roles.manage')}
      />
    </div>
  );
}
