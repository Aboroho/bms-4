import type { Metadata } from 'next';

import { PageHeader } from '@/components/shared/page-header';
import { SectionTabs } from '@/components/shared/section-tabs';
import { RoleEditor } from '@/features/admin/ui/components/role-editor';
import { listRoles } from '@/features/admin/server';
import { PERMISSIONS } from '@/lib/permissions';
import { requirePermission } from '@/lib/auth/authorize';

export const metadata: Metadata = { title: 'Roles & permissions' };

export default async function RolesPage() {
  const user = await requirePermission('roles.manage');
  const roles = await listRoles();

  return (
    <div className="space-y-5">
      <PageHeader
        title="Roles & permissions"
        description="Global roles carry business-wide permissions; store roles carry store operations and are assigned per store. Elevated permissions always require an audited reason."
        breadcrumbs={[{ label: 'Administration' }, { label: 'Roles' }]}
      />
      <SectionTabs
        label="Administration sections"
        items={[
          { href: '/admin/users', label: 'Users' },
          { href: '/admin/roles', label: 'Roles' },
          { href: '/admin/employees', label: 'Employees' },
          { href: '/admin/stores', label: 'Stores' },
          { href: '/settings/general', label: 'Settings' },
        ]}
      />
      <RoleEditor
        roles={roles.map((role) => ({
          id: role.id,
          name: role.name,
          description: role.description,
          scope: role.scope === 'GLOBAL' ? ('GLOBAL' as const) : ('STORE' as const),
          isSystem: role.isSystem,
          version: role.version,
          users: role.userCount,
          // Direct selections and stored `anyOf` choices — exactly what the
          // dependency-aware editor needs to rebuild its model.
          permissions: role.rolePermissions.map((entry) => entry.permission.key),
          dependencyChoices: Object.fromEntries(role.dependencyChoices.map((choice) => [choice.permissionKey, choice.chosenKey])),
        }))}
        permissions={PERMISSIONS.map((permission) => ({
          key: permission.key,
          label: permission.label,
          group: permission.group,
          description: permission.description,
          scope: permission.scope === 'GLOBAL' ? ('GLOBAL' as const) : ('STORE' as const),
          riskLevel: (permission.riskLevel === 'ELEVATED' || permission.riskLevel === 'SYSTEM' ? permission.riskLevel : 'STANDARD') as
            | 'STANDARD'
            | 'ELEVATED'
            | 'SYSTEM',
        }))}
        canManage
        canManageSystem={user.isSuperAdmin}
      />
    </div>
  );
}
