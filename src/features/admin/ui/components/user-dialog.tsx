'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { KeyRound, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { createUserAction, resetPasswordAction, updateUserAction } from '@/features/admin/server/actions';

type RoleOption = { id: string; name: string };
type StoreOption = { id: string; name: string };

export type EditableUser = {
  id: string;
  name: string;
  email: string;
  username: string;
  phone: string | null;
  isSuperAdmin: boolean;
  isActive: boolean;
  globalRoleId: string | null;
  storeRoles: Array<{ storeId: string; roleId: string }>;
};

type StoreRoleRow = { storeId: string; roleId: string };

/**
 * Creates or edits a staff account (spec 10). Store access is an explicit
 * list of rows — store plus store role — and every row is required: there is no
 * silent all-store assignment and no primary-store inference. The optional
 * Global Role covers business-wide permissions; `isSuperAdmin` is only
 * grantable by a Super Administrator.
 */
export function UserDialog({
  globalRoles,
  storeRoles,
  stores,
  user,
  mode,
  canGrantSuperAdmin = false,
}: {
  globalRoles: RoleOption[];
  storeRoles: RoleOption[];
  stores: StoreOption[];
  user?: EditableUser;
  mode: 'create' | 'edit';
  canGrantSuperAdmin?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState(user?.name ?? '');
  const [email, setEmail] = React.useState(user?.email ?? '');
  const [username, setUsername] = React.useState(user?.username ?? '');
  const [phone, setPhone] = React.useState(user?.phone ?? '');
  const [globalRoleId, setGlobalRoleId] = React.useState(user?.globalRoleId ?? '');
  const [rows, setRows] = React.useState<StoreRoleRow[]>(user?.storeRoles ?? []);
  const [password, setPassword] = React.useState('');
  const [isActive, setIsActive] = React.useState(user?.isActive ?? true);
  const [isSuperAdmin, setIsSuperAdmin] = React.useState(user?.isSuperAdmin ?? false);
  const [mustChange, setMustChange] = React.useState(true);
  const [pending, startTransition] = React.useTransition();

  const addRow = () => {
    const used = new Set(rows.map((row) => row.storeId));
    const nextStore = stores.find((store) => !used.has(store.id));
    if (!nextStore) return;
    setRows((current) => [...current, { storeId: nextStore.id, roleId: storeRoles[0]?.id ?? '' }]);
  };

  const updateRow = (index: number, patch: Partial<StoreRoleRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const removeRow = (index: number) => setRows((current) => current.filter((_, i) => i !== index));

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result =
        mode === 'create'
          ? await createUserAction({
              name,
              email,
              username,
              phone,
              globalRoleId: globalRoleId || null,
              storeRoles: rows.filter((row) => row.storeId && row.roleId),
              isSuperAdmin,
              password,
              mustChangePassword: mustChange,
            })
          : await updateUserAction({
              userId: user!.id,
              name,
              phone,
              globalRoleId: globalRoleId || null,
              storeRoles: rows.filter((row) => row.storeId && row.roleId),
              isActive,
              isSuperAdmin,
            });
      if (result.ok) {
        toast.success(mode === 'create' ? 'Staff account created.' : 'Staff account updated.');
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  return (
    <>
      {mode === 'create' ? (
        <>
          <Button onClick={() => setOpen(true)} className="hidden md:inline-flex">
            <Plus className="size-4" /> Add staff
          </Button>
          <MobileCreateFabButton label="Add staff account" onClick={() => setOpen(true)} />
        </>
      ) : (
        <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
          <Pencil className="size-3.5" /> Edit
        </Button>
      )}
      <ResponsiveDialog
        mobileDefaultHeight={0.72}
        open={open}
        onOpenChange={setOpen}
        title={mode === 'create' ? 'Add staff account' : `Edit ${user?.name}`}
        description={
          mode === 'create'
            ? 'Create a login and choose exactly which stores this person works in and with which store role.'
            : 'Update the person’s details and their explicit store roles. Changes apply at next sign-in or store switch.'
        }
        maxWidth="sm:max-w-2xl"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="user-form" loading={pending}>
              {mode === 'create' ? 'Create account' : 'Save changes'}
            </Button>
          </>
        }
      >
        <form id="user-form" onSubmit={submit} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="user-name">Name</Label>
              <Input id="user-name" value={name} onChange={(event) => setName(event.target.value)} required maxLength={150} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="user-phone">Phone (optional)</Label>
              <Input id="user-phone" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={30} />
            </div>
            {mode === 'create' ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="user-email">Email</Label>
                  <Input id="user-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="user-username">Username</Label>
                  <Input id="user-username" value={username} onChange={(event) => setUsername(event.target.value)} required maxLength={40} />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="user-password">Password</Label>
                  <Input id="user-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} />
                </div>
                <div className="flex items-end pb-2">
                  <label className="flex items-center gap-2 text-xs">
                    <Checkbox checked={mustChange} onCheckedChange={(value) => setMustChange(value === true)} />
                    Require a password change at first sign-in
                  </label>
                </div>
              </>
            ) : (
              <div className="space-y-1.5">
                <Label>Account status</Label>
                <label className="flex items-center gap-2 pb-2 text-xs">
                  <Checkbox checked={isActive} onCheckedChange={(value) => setIsActive(value === true)} />
                  Active (can sign in)
                </label>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label>Global role (optional)</Label>
            <Select value={globalRoleId || '__none__'} onValueChange={(value) => setGlobalRoleId(value === '__none__' ? '' : value)}>
              <SelectTrigger>
                <SelectValue placeholder="No global role" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none__">No global role</SelectItem>
                {globalRoles.map((role) => (
                  <SelectItem key={role.id} value={role.id}>
                    {role.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Business-wide permissions only. Store work comes from the store roles below.</p>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label>Store roles</Label>
              <Button type="button" size="sm" variant="outline" onClick={addRow} disabled={rows.length >= stores.length}>
                <Plus className="size-3.5" /> Add store
              </Button>
            </div>
            {rows.length === 0 ? <p className="text-xs text-muted-foreground">No stores yet — this account will not see any store data.</p> : null}
            {rows.map((row, index) => {
              const usedElsewhere = new Set(rows.filter((_, i) => i !== index).map((candidate) => candidate.storeId));
              return (
                <div key={index} className="flex flex-wrap items-center gap-2 rounded-lg border p-2">
                  <Select value={row.storeId} onValueChange={(value) => updateRow(index, { storeId: value })}>
                    <SelectTrigger className="w-[190px]">
                      <SelectValue placeholder="Choose a store" />
                    </SelectTrigger>
                    <SelectContent>
                      {stores.map((store) => (
                        <SelectItem key={store.id} value={store.id} disabled={usedElsewhere.has(store.id)}>
                          {store.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Select value={row.roleId} onValueChange={(value) => updateRow(index, { roleId: value })}>
                    <SelectTrigger className="w-[210px]">
                      <SelectValue placeholder="Choose a store role" />
                    </SelectTrigger>
                    <SelectContent>
                      {storeRoles.map((role) => (
                        <SelectItem key={role.id} value={role.id}>
                          {role.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button type="button" size="icon" variant="ghost" onClick={() => removeRow(index)} aria-label="Remove store role">
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              );
            })}
            <p className="text-xs text-muted-foreground">Every row is explicit: one store, one store role. A store appears at most once.</p>
          </div>

          {canGrantSuperAdmin ? (
            <div className="space-y-2 rounded-lg border p-3">
              <label className="flex items-start gap-2 text-xs">
                <Checkbox checked={isSuperAdmin} onCheckedChange={(value) => setIsSuperAdmin(value === true)} className="mt-0.5" />
                <span>
                  <span className="font-medium">Super Administrator</span>
                  <span className="block text-muted-foreground">
                    Full access to every store and every management area, including editing roles used by Super Administrators and the protected system role
                    templates. Only a Super Administrator can grant or revoke this.
                  </span>
                </span>
              </label>
            </div>
          ) : null}

          {mode === 'edit' ? <ResetPassword userId={user!.id} name={user!.name} /> : null}
        </form>
      </ResponsiveDialog>
    </>
  );
}

function ResetPassword({ userId, name }: { userId: string; name: string }) {
  const [password, setPassword] = React.useState('');
  const [mustChange, setMustChange] = React.useState(true);
  const [pending, startTransition] = React.useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await resetPasswordAction({ userId, password, mustChangePassword: mustChange });
      if (result.ok) {
        toast.success(`Password reset for ${name}.`);
        setPassword('');
      } else {
        toast.error(result.fieldErrors ? (Object.values(result.fieldErrors).flat()[0] ?? result.error) : result.error);
      }
    });
  };

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <Label htmlFor="reset-password">Reset password</Label>
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2">
        <Input
          id="reset-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          placeholder="New password"
          className="w-[220px]"
          minLength={8}
          required
        />
        <label className="flex items-center gap-1.5 text-xs">
          <Checkbox checked={mustChange} onCheckedChange={(value) => setMustChange(value === true)} />
          Must change at next sign-in
        </label>
        <Button type="submit" size="sm" variant="outline" loading={pending}>
          <KeyRound className="size-3.5" /> Reset
        </Button>
      </form>
    </div>
  );
}
