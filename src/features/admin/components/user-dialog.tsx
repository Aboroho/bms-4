'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { KeyRound, Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { createUserAction, resetPasswordAction, updateUserAction } from '@/features/admin/actions';

type RoleOption = { id: string; name: string; isAdministrator: boolean };
type StoreOption = { id: string; name: string };

export type EditableUser = {
  id: string;
  name: string;
  email: string;
  username: string;
  phone: string | null;
  roleId: string;
  isActive: boolean;
  storeIds: string[];
};

/**
 * Creates or edits a staff account. Store access is a checklist because a person
 * can work across branches; the first chosen store becomes their default.
 */
export function UserDialog({
  roles,
  stores,
  user,
  mode,
}: {
  roles: RoleOption[];
  stores: StoreOption[];
  user?: EditableUser;
  mode: 'create' | 'edit';
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState(user?.name ?? '');
  const [email, setEmail] = React.useState(user?.email ?? '');
  const [username, setUsername] = React.useState(user?.username ?? '');
  const [phone, setPhone] = React.useState(user?.phone ?? '');
  const [roleId, setRoleId] = React.useState(user?.roleId ?? roles.find((role) => !role.isAdministrator)?.id ?? roles[0]?.id ?? '');
  const [storeIds, setStoreIds] = React.useState<string[]>(user?.storeIds ?? stores.map((store) => store.id));
  const [password, setPassword] = React.useState('');
  const [isActive, setIsActive] = React.useState(user?.isActive ?? true);
  const [mustChange, setMustChange] = React.useState(true);
  const [pending, startTransition] = React.useTransition();

  const toggleStore = (storeId: string) => {
    setStoreIds((current) => (current.includes(storeId) ? current.filter((id) => id !== storeId) : [...current, storeId]));
  };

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
              roleId,
              storeIds,
              primaryStoreId: storeIds[0] ?? null,
              password,
              mustChangePassword: mustChange,
            })
          : await updateUserAction({ userId: user!.id, name, phone, roleId, storeIds, isActive });
      if (result.ok) {
        toast.success(mode === 'create' ? 'Staff account created.' : 'Staff account updated.');
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  const role = roles.find((candidate) => candidate.id === roleId);

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          {mode === 'create' ? (
            <Button>
              <Plus className="size-4" /> Add staff
            </Button>
          ) : (
            <Button size="sm" variant="ghost">
              <Pencil className="size-3.5" /> Edit
            </Button>
          )}
        </DialogTrigger>
      </Dialog>
      {/*
       * A full account form: name, email, username, phone, role, per-store
       * access and a password. On a phone that is the bottom drawer, not a
       * modal whose footer disappears behind the keyboard.
       */}
      <ResponsiveDialog
        open={open}
        onOpenChange={setOpen}
        title={mode === 'create' ? 'Add a staff account' : `Edit ${user?.name}`}
        description={
          mode === 'create'
            ? 'The person signs in with their email or username and can switch between the stores they are given.'
            : 'Changing the role takes effect on their next request. Their password is reset separately.'
        }
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="staff-form" loading={pending}>
              {mode === 'create' ? 'Create account' : 'Save changes'}
            </Button>
          </>
        }
      >
        <form id="staff-form" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="staff-name">Full name</Label>
              <Input id="staff-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={150} required />
            </div>
            {mode === 'create' ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="staff-email">Email</Label>
                  <Input id="staff-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="staff-username">Username</Label>
                  <Input id="staff-username" value={username} onChange={(event) => setUsername(event.target.value)} placeholder="e.g. rafiq" required />
                </div>
              </>
            ) : (
              <div className="space-y-1.5 sm:col-span-2">
                <Label>Sign-in</Label>
                <p className="rounded-md bg-muted/40 px-2 py-1.5 text-xs text-muted-foreground">
                  {user?.email} · <span className="font-mono">{user?.username}</span>
                </p>
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="staff-phone">Phone (optional)</Label>
              <Input id="staff-phone" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={30} />
            </div>
            <div className="space-y-1.5">
              <Label>Role</Label>
              <Select value={roleId} onValueChange={setRoleId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a role" />
                </SelectTrigger>
                <SelectContent>
                  {roles.map((candidate) => (
                    <SelectItem key={candidate.id} value={candidate.id}>
                      {candidate.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {role?.isAdministrator ? <Badge variant="warning">Full administrator access</Badge> : null}
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Store access</Label>
              <div className="grid gap-1 rounded-md border p-2 sm:grid-cols-2">
                {stores.map((store) => (
                  <label key={store.id} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={storeIds.includes(store.id)} onCheckedChange={() => toggleStore(store.id)} />
                    {store.name}
                    {storeIds[0] === store.id ? <span className="text-[11px] text-muted-foreground">(default)</span> : null}
                  </label>
                ))}
              </div>
              <p className="text-[11px] text-muted-foreground">Leave all unchecked for administrators who only use the all-stores view.</p>
            </div>
            {mode === 'create' ? (
              <>
                <div className="space-y-1.5">
                  <Label htmlFor="staff-password">Temporary password</Label>
                  <Input id="staff-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} />
                </div>
                <label className="flex items-center gap-2 self-end pb-2 text-xs">
                  <Checkbox checked={mustChange} onCheckedChange={(checked) => setMustChange(checked === true)} />
                  Force a password change at first sign-in
                </label>
              </>
            ) : (
              <label className="flex items-center gap-2 text-xs sm:col-span-2">
                <Checkbox checked={isActive} onCheckedChange={(checked) => setIsActive(checked === true)} />
                Account is active (inactive accounts cannot sign in)
              </label>
            )}
          </div>
        </form>
      </ResponsiveDialog>
    </>
  );
}

/** Sets a new password and ends the person's other sessions. */
export function ResetPasswordDialog({ userId, name }: { userId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [mustChange, setMustChange] = React.useState(true);
  const [pending, startTransition] = React.useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await resetPasswordAction({ userId, password, mustChangePassword: mustChange });
      if (result.ok) {
        toast.success(`Password reset for ${name}. Their sessions were signed out.`);
        setPassword('');
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <KeyRound className="size-3.5" /> Password
        </Button>
      </DialogTrigger>
      {/* @mobile-ok short dialog: a handful of controls, readable at phone width */}
      <DialogContent className="sm:max-w-md">
        <form onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>Reset the password for {name}</DialogTitle>
            <DialogDescription>Their existing sessions are signed out immediately — that is the point of a reset.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-4">
            <div className="space-y-1.5">
              <Label htmlFor="new-password">New password</Label>
              <Input id="new-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} required />
              <p className="text-[11px] text-muted-foreground">At least 8 characters, mixing letters and numbers.</p>
            </div>
            <label className="flex items-center gap-2 text-xs">
              <Checkbox checked={mustChange} onCheckedChange={(checked) => setMustChange(checked === true)} />
              Force a change at their next sign-in
            </label>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" loading={pending}>
              Reset password
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
