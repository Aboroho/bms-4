'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Info, Link2, Lock, Plus, ShieldCheck, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Textarea } from '@/components/ui/textarea';
import { createRoleAction, updateRoleAction } from '@/features/admin/server/actions';
import {
  buildSelectionModel,
  chooseAlternative,
  togglePermission,
  type SelectionState,
} from '@/features/admin/ui/components/role-permission-selection';
import { permissionDefinition, type PermissionKey } from '@/lib/permissions';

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
  /** The direct selections stored on the role — never the expanded closure. */
  permissions: string[];
  /** Administrator picks for `anyOf` dependency groups. */
  dependencyChoices?: Record<string, string>;
};

/**
 * Role editors (spec 10): one editor per scope — Global roles hold only
 * GLOBAL-scope permissions, Store roles only STORE-scope ones.
 *
 * Permissions are chosen through a dependency-aware model (spec 5). The editor
 * always keeps **direct** selections and **effective** permissions apart:
 * ticking a permission pulls in the prerequisites the catalogue says it needs,
 * those appear checked and locked naming the permission that required them, and
 * unticking recalculates the whole closure — releasing a dependency only when
 * nothing else needs it and the administrator did not select it himself.
 *
 * Dependencies themselves are security rules held in source control: they are
 * never editable here, and the server re-derives and re-validates every one of
 * them. ELEVATED permissions are marked; SYSTEM permissions are grantable only
 * by a Super Administrator and are disabled here otherwise.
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
        description="Store operations: orders, line outcomes, exchanges, inventory, purchases, payments, reports and store settings. Assigned per user, per store."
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
          options={permissions.filter((permission) => permission.scope === editing.scope)}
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
          <CreateRoleDialog scope={scope} options={permissions.filter((permission) => permission.scope === scope)} canManageSystem={canManageSystem} />
        ) : null}
      </div>
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {roles.map((role) => {
          const model = buildSelectionModel({ direct: role.permissions, choices: role.dependencyChoices }, role.scope);
          return (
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
                  <Badge variant="info">{model.direct.length} selected</Badge>
                  <Badge variant="muted">{model.effective.length} effective</Badge>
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
          );
        })}
      </div>
    </section>
  );
}

function CreateRoleDialog({
  scope,
  options,
  canManageSystem,
}: {
  scope: 'GLOBAL' | 'STORE';
  options: PermissionOption[];
  canManageSystem: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState('');
  const [description, setDescription] = React.useState('');
  const defaults = scope === 'STORE' ? ['orders.view', 'inventory.view'] : ['products.view'];
  const [selection, setSelection] = React.useState<SelectionState>({ direct: defaults as PermissionKey[], choices: {} });
  const [pending, startTransition] = React.useTransition();
  const model = React.useMemo(() => buildSelectionModel(selection, scope), [selection, scope]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await createRoleAction({
        name,
        description,
        scope,
        // Direct selections and dependency choices only. The server derives the
        // effective set itself and refuses anything it did not calculate.
        permissions: model.direct,
        dependencyChoices: model.usedChoices,
      });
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
        description="Start from the view-only set and add the actions this job actually needs. Prerequisites are selected for you and shown as required."
        maxWidth="sm:max-w-3xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="create-role-form" loading={pending} disabled={model.direct.length === 0 || model.pendingChoices.length > 0}>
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
          <PermissionPicker scope={scope} options={options} selection={selection} onChange={setSelection} canManageSystem={canManageSystem} />
        </form>
      </ResponsiveDialog>
    </>
  );
}

function EditRoleDialog({
  role,
  options,
  canManageSystem,
  onClose,
}: {
  role: RoleRecord;
  options: PermissionOption[];
  canManageSystem: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [name, setName] = React.useState(role.name);
  const [description, setDescription] = React.useState(role.description ?? '');
  const [selection, setSelection] = React.useState<SelectionState>({
    direct: role.permissions as PermissionKey[],
    choices: (role.dependencyChoices ?? {}) as Record<string, PermissionKey>,
  });
  const [pending, startTransition] = React.useTransition();
  const model = React.useMemo(() => buildSelectionModel(selection, role.scope), [selection, role.scope]);

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await updateRoleAction({
        roleId: role.id,
        name,
        description,
        scope: role.scope,
        permissions: model.direct,
        dependencyChoices: model.usedChoices,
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
      maxWidth="sm:max-w-3xl"
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button type="submit" form="edit-role-form" loading={pending} disabled={model.direct.length === 0 || model.pendingChoices.length > 0}>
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
        <PermissionPicker scope={role.scope} options={options} selection={selection} onChange={setSelection} canManageSystem={canManageSystem} />
      </form>
    </ResponsiveDialog>
  );
}

/**
 * Dependency-aware permission picker.
 *
 * A permission can be in three states: not selected, **directly selected** by
 * the administrator, or **automatically required** by something he selected.
 * Automatically required permissions are checked and locked, and each one names
 * the permission(s) that require it, so nobody has to guess why a box is on.
 */
function PermissionPicker({
  scope,
  options,
  selection,
  onChange,
  canManageSystem,
}: {
  scope: 'GLOBAL' | 'STORE';
  options: PermissionOption[];
  selection: SelectionState;
  onChange: (next: SelectionState) => void;
  canManageSystem: boolean;
}) {
  const model = React.useMemo(() => buildSelectionModel(selection, scope), [selection, scope]);
  const groups = React.useMemo(() => grouped(options), [options]);

  return (
    <div className="space-y-3">
      <SelectionSummary model={model} />

      {model.pendingChoices.length > 0 ? (
        <div className="space-y-2 rounded-lg border border-warning/40 bg-warning/5 p-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold">
            <Info className="size-3.5" /> Choose one prerequisite
          </p>
          <p className="text-xs text-muted-foreground">
            These permissions need one prerequisite from a list of alternatives. Pick the one this role should receive — only the permission you choose is
            added, not every option.
          </p>
          {model.pendingChoices.map((entry) => (
            <div key={entry.key} className="rounded-md border bg-background p-2.5">
              <p className="text-xs font-medium">{entry.label}</p>
              <RadioGroup
                className="mt-1.5 gap-1.5"
                value={selection.choices[entry.key] ?? ''}
                onValueChange={(value) => onChange(chooseAlternative(selection, entry.key, value as PermissionKey, scope))}
              >
                {entry.alternatives.map((alternative) => (
                  <label key={alternative.key} className="flex items-start gap-2 text-xs" title={permissionDefinition(alternative.key)?.description ?? ''}>
                    <RadioGroupItem value={alternative.key} className="mt-0.5" />
                    <span>
                      {alternative.label}
                      {permissionDefinition(alternative.key)?.description ? (
                        <span className="block text-muted-foreground">{permissionDefinition(alternative.key)?.description}</span>
                      ) : null}
                    </span>
                  </label>
                ))}
              </RadioGroup>
            </div>
          ))}
        </div>
      ) : null}

      {groups.map(([group, items]) => (
        <div key={group} className="rounded-lg border p-3">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group}</p>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {items.map((permission) => {
              const key = permission.key as PermissionKey;
              const systemLocked = permission.riskLevel === 'SYSTEM' && !canManageSystem;
              const automatic = model.isAutomatic(key);
              const direct = model.isDirect(key);
              const requiredBy = model.requiredByOf(key);
              const disabled = systemLocked || automatic;
              return (
                <label
                  key={permission.key}
                  className={`flex items-start gap-2 text-xs ${disabled ? 'opacity-70' : ''}`}
                  title={permission.description}
                  data-permission-key={permission.key}
                  data-permission-state={direct ? 'direct' : automatic ? 'automatic' : 'off'}
                >
                  <Checkbox
                    checked={direct || automatic}
                    disabled={disabled}
                    onCheckedChange={() => onChange(togglePermission(selection, key, scope))}
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-center gap-1">
                      {permission.label}
                      {permission.riskLevel === 'ELEVATED' ? <span className="text-[10px] uppercase text-muted-foreground">elevated</span> : null}
                      {permission.riskLevel === 'SYSTEM' ? <span className="text-[10px] uppercase text-muted-foreground">system</span> : null}
                      {automatic ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                          <Lock className="size-2.5" /> required
                        </span>
                      ) : null}
                      {direct && requiredBy.length > 0 ? (
                        <span className="inline-flex items-center gap-0.5 rounded bg-muted px-1 py-0.5 text-[10px] font-medium uppercase text-muted-foreground">
                          <Link2 className="size-2.5" /> selected + required
                        </span>
                      ) : null}
                    </span>
                    {automatic ? (
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        Automatically selected — required by {requiredBy.map((source) => permissionDefinition(source)?.label ?? source).join(', ')}.
                      </span>
                    ) : null}
                    {direct && requiredBy.length > 0 ? (
                      <span className="mt-0.5 block text-[11px] text-muted-foreground">
                        You selected this directly, and it is also required by {requiredBy.map((source) => permissionDefinition(source)?.label ?? source).join(', ')}.
                      </span>
                    ) : null}
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      ))}

      {model.external.length > 0 ? (
        <div className="space-y-1.5 rounded-lg border border-dashed p-3">
          <p className="flex items-center gap-1.5 text-xs font-semibold">
            <Link2 className="size-3.5" /> Prerequisites outside this role
          </p>
          <p className="text-xs text-muted-foreground">
            A {scope === 'STORE' ? 'Store' : 'Global'} role never adds a {scope === 'STORE' ? 'Global' : 'Store'} permission to itself. These are checked against
            the user’s combined permissions when the role is assigned — assign the other role separately if they are missing.
          </p>
          <ul className="space-y-1 text-xs">
            {model.external.map((entry) => (
              <li key={`${entry.requiredBy}-${entry.key}`} className="text-muted-foreground">
                <span className="font-medium text-foreground">{entry.label}</span> ({entry.scope === 'GLOBAL' ? 'Global' : 'Store'} scope) — required by{' '}
                {entry.requiredByLabel}.
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <p className="text-xs text-muted-foreground">
        Elevated permissions are the ones that bypass a business rule (override a status, refund above collected, confirm without stock). Required companion
        permissions come from the catalogue and cannot be edited here — the server re-derives and re-checks every dependency on save.
      </p>
    </div>
  );
}

/** Direct versus effective, spelled out so the difference is never ambiguous. */
function SelectionSummary({ model }: { model: ReturnType<typeof buildSelectionModel> }) {
  return (
    <div className="rounded-lg border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="info">{model.direct.length} directly selected</Badge>
        <Badge variant="muted">{model.automatic.length} automatically required</Badge>
        <Badge variant="outline">{model.effective.length} effective permissions</Badge>
      </div>
      <p className="mt-1.5 flex items-start gap-1.5 text-xs text-muted-foreground">
        <Sparkles className="mt-0.5 size-3 shrink-0" />
        <span>
          Directly selected permissions are saved to the role. Automatically required ones are added because something you selected needs them — they are derived
          from the catalogue every time the role is used, so they are never stored as separate grants. Deselecting the permission that required one releases it,
          unless you selected it yourself or something else still needs it.
        </span>
      </p>
      {model.automatic.length > 0 ? (
        <ul className="mt-2 flex flex-wrap gap-1.5">
          {model.automatic.map((entry) => (
            <li key={entry.key}>
              <Badge variant="muted" title={`Required by ${entry.requiredBy.map((key) => permissionDefinition(key)?.label ?? key).join(', ')}`}>
                <Lock className="mr-1 size-2.5" />
                {permissionDefinition(entry.key)?.label ?? entry.key}
              </Badge>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
