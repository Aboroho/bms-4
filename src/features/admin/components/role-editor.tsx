'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Lock, Plus, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { createRoleAction, updateRoleAction } from '@/features/admin/actions';

export type PermissionOption = { key: string; label: string; group: string; adminOnly: boolean };
export type RoleRecord = {
  id: string;
  name: string;
  description: string | null;
  isAdministrator: boolean;
  isSystem: boolean;
  version: number;
  users: number;
  permissions: string[];
};

/**
 * Role editor. Permissions are grouped the way the business thinks about them,
 * and administrator-only permissions are marked before they are granted — they
 * are the ones that bypass a business rule (override a status, refund above
 * collected, confirm without stock).
 */
export function RoleEditor({ roles, permissions, canManage }: { roles: RoleRecord[]; permissions: PermissionOption[]; canManage: boolean }) {
  const [editing, setEditing] = React.useState<RoleRecord | null>(null);
  const groups = React.useMemo(() => {
    const map = new Map<string, PermissionOption[]>();
    for (const permission of permissions) {
      map.set(permission.group, [...(map.get(permission.group) ?? []), permission]);
    }
    return [...map.entries()];
  }, [permissions]);

  return (
    <div className="space-y-4">
      {canManage ? <CreateRoleDialog groups={groups} /> : null}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {roles.map((role) => (
          <Card key={role.id} className="flex flex-col">
            <CardHeader className="pb-2">
              <CardTitle className="flex items-center gap-2 text-base">
                {role.isAdministrator ? <ShieldCheck className="size-4 text-warning-foreground dark:text-warning" /> : null}
                {role.name}
                {role.isSystem ? <Badge variant="outline">System</Badge> : null}
              </CardTitle>
              <CardDescription>{role.description ?? (role.isAdministrator ? 'Every permission, including overrides.' : 'Custom role')}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                <Badge variant="muted">{role.users} user(s)</Badge>
                {role.isAdministrator ? <Badge variant="warning">All permissions</Badge> : <Badge variant="info">{role.permissions.length} permissions</Badge>}
              </div>
              {role.permissions.filter((key) => permissions.find((permission) => permission.key === key)?.adminOnly).length > 0 && !role.isAdministrator ? (
                <p className="text-[11px] text-warning-foreground dark:text-warning">Includes override permissions.</p>
              ) : null}
              <div className="mt-auto">
                {role.isAdministrator ? (
                  <p className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <Lock className="size-3" /> The administrator role is fixed.
                  </p>
                ) : (
                  <Button size="sm" variant="outline" onClick={() => setEditing(role)} disabled={!canManage}>
                    Edit permissions
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </div>
      {editing ? <EditRoleDialog role={editing} groups={groups} onClose={() => setEditing(null)} /> : null}
    </div>
  );
}

function CreateRoleDialog({ groups }: { groups: Array<[string, PermissionOption[]]> }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const [selected, setSelected] = React.useState<string[]>(['products.view', 'orders.view', 'inventory.view']);
  const [pending, startTransition] = React.useTransition();

  const toggle = (key: string) => setSelected((current) => (current.includes(key) ? current.filter((value) => value !== key) : [...current, key]));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await createRoleAction({ name, description, permissions: selected });
      if (result.ok) {
        toast.success(`Role "${result.data.name}" created.`);
        setOpen(false);
        setName('');
        setDescription('');
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <Plus className="size-4" /> New role
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Create a role</DialogTitle>
            <DialogDescription>Start from the view-only set and add the actions this job actually needs.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-4">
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
            <PermissionPicker groups={groups} selected={selected} onToggle={toggle} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={selected.length === 0}>
              Create role
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EditRoleDialog({ role, groups, onClose }: { role: RoleRecord; groups: Array<[string, PermissionOption[]]>; onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = React.useState(role.name);
  const [description, setDescription] = React.useState(role.description ?? '');
  const [selected, setSelected] = React.useState<string[]>(role.permissions);
  const [pending, startTransition] = React.useTransition();
  const toggle = (key: string) => setSelected((current) => (current.includes(key) ? current.filter((value) => value !== key) : [...current, key]));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await updateRoleAction({ roleId: role.id, name, description, permissions: selected, expectedVersion: role.version });
      if (result.ok) {
        toast.success(`Role "${name}" updated.`);
        onClose();
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Edit {role.name}</DialogTitle>
            <DialogDescription>
              {role.users} person(s) hold this role; changes apply to all of them immediately. Override permissions are marked and are the ones that skip a business rule.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-4">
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
            <PermissionPicker groups={groups} selected={selected} onToggle={toggle} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" loading={pending} disabled={selected.length === 0}>
              Save role
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Admin-only permissions are disabled: they cannot be granted through a role. */
function PermissionPicker({ groups, selected, onToggle }: { groups: Array<[string, PermissionOption[]]>; selected: string[]; onToggle: (key: string) => void }) {
  return (
    <div className="space-y-3">
      {groups.map(([group, items]) => (
        <div key={group} className="rounded-lg border p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group}</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {items.map((permission) => (
              <label key={permission.key} className={`flex items-start gap-2 text-xs ${permission.adminOnly ? 'opacity-60' : ''}`}>
                <Checkbox checked={selected.includes(permission.key)} disabled={permission.adminOnly} onCheckedChange={() => onToggle(permission.key)} className="mt-0.5" />
                <span>
                  {permission.label}
                  {permission.adminOnly ? <span className="ml-1 text-[10px] uppercase text-muted-foreground">admin only</span> : null}
                </span>
              </label>
            ))}
          </div>
        </div>
      ))}
      <p className="text-[11px] text-muted-foreground">Administrator-only permissions (overrides) are not granted through roles; they come with the administrator role.</p>
    </div>
  );
}
