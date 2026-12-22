'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Lock, Plus, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { createRoleAction, updateRoleAction } from '@/features/admin/server/actions';

export type PermissionOption = {
  key: string;
  label: string;
  group: string;
  description: string;
  scope: 'GLOBAL' | 'STORE';
  riskLevel: 'STANDARD' | 'ELEVATED' | 'SYSTEM';
};

export type RoleRecord = {
  id: string;
  name: string;
  description: string | null;
  scope: 'GLOBAL' | 'STORE';
  isSystem: boolean;
  version: number;
  users: number;
  permissions: string[];
};

/**
 * Role editors (spec 10): one editor per scope — Global roles hold only
 * GLOBAL-scope permissions, Store roles only STORE-scope ones. Dependencies
 * between permissions are security rules held in source control: the editor
 * never shows them as editable and the server re-checks every one of them.
 * ELEVATED permissions are marked; SYSTEM permissions are grantable only by a
 * Super Administrator and are disabled here otherwise.
 */
export function RoleEditor({
  roles,
  permissions,
  canManage,
  canManageSystem = false,
}: {
  roles: RoleRecord[];
  permissions: PermissionOption[];
  canManage: boolean;
  canManageSystem?: boolean;
}) {
  const [editing, setEditing] = React.useState<RoleRecord | null>(null);
  const globalRoles = roles.filter((role) => role.scope === 'GLOBAL');
  const storeRoles = roles.filter((role) => role.scope === 'STORE');

  return (
    <div className="space-y-6">
      <RoleSection
        title="Global roles"
        description="Business-wide permissions: catalogue, customers, suppliers, administration and ecommerce. One optional Global Role per user."
        roles={globalRoles}
        scope="GLOBAL"
        permissions={permissions}
        canManage={canManage}
        canManageSystem={canManageSystem}
        onEdit={setEditing}
      />
      <RoleSection
        title="Store roles"
        description="Store operations: orders, inventory, purchases, payments, reports and store settings. Assigned per user, per store."
        roles={storeRoles}
        scope="STORE"
        permissions={permissions}
        canManage={canManage}
        canManageSystem={canManageSystem}
        onEdit={setEditing}
      />
      {editing ? (
        <EditRoleDialog
          role={editing}
          groups={grouped(permissions.filter((permission) => permission.scope === editing.scope))}
          canManageSystem={canManageSystem}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </div>
  );
}

function grouped(permissions: PermissionOption[]): Array<[string, PermissionOption[]]> {
  const map = new Map<string, PermissionOption[]>();
  for (const permission of permissions) {
    map.set(permission.group, [...(map.get(permission.group) ?? []), permission]);
  }
  return [...map.entries()];
}

function RoleSection({
  title,
  description,
  roles,
  scope,
  permissions,
  canManage,
  canManageSystem,
  onEdit,
}: {
  title: string;
  description: string;
  roles: RoleRecord[];
  scope: 'GLOBAL' | 'STORE';
  permissions: PermissionOption[];
  canManage: boolean;
  canManageSystem: boolean;
  onEdit: (role: RoleRecord) => void;
}) {
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold">{title}</h2>
          <p className="text-xs text-muted-foreground">{description}</p>
        </div>
        {canManage ? (
          <CreateRoleDialog scope={scope} groups={grouped(permissions.filter((permission) => permission.scope === scope))} canManageSystem={canManageSystem} />
        ) : null}
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {roles.map((role) => (
          <Card key={role.id} className="flex flex-col">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                {role.isSystem ? <ShieldCheck className="size-4 text-warning-foreground dark:text-warning" /> : null}
                {role.name}
                {role.isSystem ? <Badge variant="outline">Template</Badge> : null}
              </CardTitle>
              <CardDescription>{role.description ?? 'Custom role'}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Badge variant="muted">{role.users} assignment(s)</Badge>
                <Badge variant="info">{role.permissions.length} permissions</Badge>
                {role.permissions.some((key) => permissions.find((permission) => permission.key === key)?.riskLevel === 'ELEVATED') ? (
                  <Badge variant="warning">Elevated</Badge>
                ) : null}
                {role.permissions.some((key) => permissions.find((permission) => permission.key === key)?.riskLevel === 'SYSTEM') ? (
                  <Badge variant="warning">System</Badge>
                ) : null}
              </div>
              <div className="mt-auto">
                {role.isSystem && !canManageSystem ? (
                  <p className="flex items-center gap-1 text-xs text-muted-foreground">
                    <Lock className="size-3" /> System templates are edited by a Super Administrator.
                  </p>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => onEdit(role)} disabled={!canManage}>
                    Edit permissions
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}

function CreateRoleDialog({
  scope,
  groups,
  canManageSystem,
}: {
  scope: 'GLOBAL' | 'STORE';
  groups: Array<[string, PermissionOption[]]>;
  canManageSystem: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const defaults = scope === 'STORE' ? ['orders.view', 'inventory.view'] : ['products.view'];
  const [selected, setSelected] = React.useState<string[]>(defaults);
  const [pending, startTransition] = React.useTransition();

  const toggle = (key: string) => setSelected((current) => (current.includes(key) ? current.filter((value) => value !== key) : [...current, key]));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await createRoleAction({ name, description, scope, permissions: selected });
      if (result.ok) {
        toast.success(`Role "${result.data.name}" created.`);
        setOpen(false);
        setName('');
        setDescription('');
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button size="sm">
            <Plus className="size-4" /> New {scope === 'GLOBAL' ? 'global' : 'store'} role
          </Button>
        </DialogTrigger>
      </Dialog>
      <ResponsiveDialog
        mobileDefaultHeight={0.72}
        open={open}
        onOpenChange={setOpen}
        title={`Create a ${scope === 'GLOBAL' ? 'global' : 'store'} role`}
        description="Start from the view-only set and add the actions this job actually needs. Required companion permissions are checked by the server."
        maxWidth="sm:max-w-2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="create-role-form" loading={pending} disabled={selected.length === 0}>
              Create role
            </Button>
          </>
        }
      >
        <form id="create-role-form" onSubmit={submit} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="role-name">Role name</Label>
              <Input id="role-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="role-description">Description (optional)</Label>
              <Input id="role-description" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
            </div>
          </div>
          <PermissionPicker groups={groups} selected={selected} onToggle={toggle} canManageSystem={canManageSystem} />
        </form>
      </ResponsiveDialog>
    </>
  );
}

function EditRoleDialog({
  role,
  groups,
  canManageSystem,
  onClose,
}: {
  role: RoleRecord;
  groups: Array<[string, PermissionOption[]]>;
  canManageSystem: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = React.useState(role.name);
  const [description, setDescription] = React.useState(role.description ?? '');
  const [selected, setSelected] = React.useState<string[]>(role.permissions);
  const [pending, startTransition] = React.useTransition();
  const toggle = (key: string) => setSelected((current) => (current.includes(key) ? current.filter((value) => value !== key) : [...current, key]));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await updateRoleAction({
        roleId: role.id,
        name,
        description,
        scope: role.scope,
        permissions: selected,
        expectedVersion: role.version,
      });
      if (result.ok) {
        toast.success(`Role "${name}" updated.`);
        onClose();
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  return (
    <ResponsiveDialog
      mobileDefaultHeight={0.78}
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Edit ${role.name}`}
      description={`${role.users} assignment(s) use this role; changes apply to all of them immediately. Elevated permissions bypass a business rule and always require an audit reason.`}
      maxWidth="sm:max-w-2xl"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form="edit-role-form" loading={pending} disabled={selected.length === 0}>
            Save role
          </Button>
        </>
      }
    >
      <form id="edit-role-form" onSubmit={submit} className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="edit-role-name">Role name</Label>
            <Input id="edit-role-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={100} required />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="edit-role-description">Description</Label>
            <Textarea id="edit-role-description" value={description} onChange={(event) => setDescription(event.target.value)} rows={1} maxLength={500} />
          </div>
        </div>
        <PermissionPicker groups={groups} selected={selected} onToggle={toggle} canManageSystem={canManageSystem} />
      </form>
    </ResponsiveDialog>
  );
}

/**
 * Permissions are checked per scope section; elevated ones are marked and
 * system ones are disabled unless a Super Administrator is editing. Prerequisite
 * dependencies are deliberately not editable here.
 */
function PermissionPicker({
  groups,
  selected,
  onToggle,
  canManageSystem,
}: {
  groups: Array<[string, PermissionOption[]]>;
  selected: string[];
  onToggle: (key: string) => void;
  canManageSystem: boolean;
}) {
  return (
    <div className="space-y-3">
      {groups.map(([group, items]) => (
        <div key={group} className="rounded-lg border p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group}</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {items.map((permission) => {
              const disabled = permission.riskLevel === 'SYSTEM' && !canManageSystem;
              return (
                <label key={permission.key} className={`flex items-start gap-2 text-xs ${disabled ? 'opacity-60' : ''}`} title={permission.description}>
                  <Checkbox checked={selected.includes(permission.key)} disabled={disabled} onCheckedChange={() => onToggle(permission.key)} className="mt-0.5" />
                  <span>
                    {permission.label}
                    {permission.riskLevel === 'ELEVATED' ? <span className="ml-1 text-xs uppercase text-muted-foreground">elevated</span> : null}
                    {permission.riskLevel === 'SYSTEM' ? <span className="ml-1 text-xs uppercase text-muted-foreground">system</span> : null}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ))}
      <p className="text-xs text-muted-foreground">
        Elevated permissions are the ones that bypass a business rule (override a status, refund above collected, confirm without stock). Required companion
        permissions are enforced by the server and cannot be edited here.
      </p>
    </div>
  );
}
