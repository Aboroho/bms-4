'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { KeyRound, Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Badge } from '@/components/ui/badge';
import { createUserAction, resetPasswordAction, updateUserAction } from '@/features/admin/server/actions';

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
  orderStoreIds: string[];
  stockViewStoreIds: string[];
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
  const [orderStoreIds, setOrderStoreIds] = React.useState<string[]>(user?.orderStoreIds ?? stores.map((store) => store.id));
  const [stockViewStoreIds, setStockViewStoreIds] = React.useState<string[]>(user?.stockViewStoreIds ?? stores.map((store) => store.id));
  const [password, setPassword] = React.useState('');
  const [isActive, setIsActive] = React.useState(user?.isActive ?? true);
  const [mustChange, setMustChange] = React.useState(true);
  const [pending, startTransition] = React.useTransition();

  const toggle = (setter: React.Dispatch<React.SetStateAction<string[]>>) => (storeId: string) => {
    setter((current) => (current.includes(storeId) ? current.filter((id) => id !== storeId) : [...current, storeId]));
  };
  const toggleStore = toggle(setStoreIds);
  const toggleOrderStore = toggle(setOrderStoreIds);
  const toggleStockViewStore = toggle(setStockViewStoreIds);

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
              orderStoreIds,
              stockViewStoreIds,
              primaryStoreId: storeIds[0] ?? null,
              password,
              mustChangePassword: mustChange,
            })
          : await updateUserAction({ userId: user!.id, name, phone, roleId, storeIds, orderStoreIds, stockViewStoreIds, isActive });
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
      {/*
       * A full account form: name, email, username, phone, role, per-store
       * access and a password. On a phone that is the bottom drawer, not a
       * modal whose footer disappears behind the keyboard.
       */}
      <ResponsiveDialog mobileDefaultHeight={0.68}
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
                    {storeIds[0] === store.id ? <span className="text-xs text-muted-foreground">(default)</span> : null}
                  </label>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">Leave all unchecked for administrators who only use the all-stores view.</p>
            </div>
            <StoreScopeField
              id="staff-order-stores"
              label="Stores for order creation"
              hint="The stores this person may take customer orders from. Nothing else in the app uses this list."
              stores={stores}
              selected={orderStoreIds}
              onToggle={toggleOrderStore}
            />
            <StoreScopeField
              id="staff-stock-view-stores"
              label="Stores for stock visibility"
              hint="The stores whose stock this person can read on the Stock page and inside the order picker."
              stores={stores}
              selected={stockViewStoreIds}
              onToggle={toggleStockViewStore}
            />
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

/**
 * One of the two independent store assignments. Kept as a checklist (rather
 * than a multi-select) because the general store access control above already
 * works that way and a person can work across several branches.
 */
function StoreScopeField({
  id,
  label,
  hint,
  stores,
  selected,
  onToggle,
}: {
  id: string;
  label: string;
  hint: string;
  stores: StoreOption[];
  selected: string[];
  onToggle: (storeId: string) => void;
}) {
  return (
    <div className="space-y-1.5 sm:col-span-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="grid gap-1 rounded-md border p-2 sm:grid-cols-2">
        {stores.map((store) => (
          <label key={store.id} className="flex items-center gap-2 text-sm">
            <Checkbox checked={selected.includes(store.id)} onCheckedChange={() => onToggle(store.id)} />
            {store.name}
          </label>
        ))}
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/** Sets a new password and ends the person's other sessions. */
export function ResetPasswordDialog({ userId, name }: { userId: string; name: string }) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [password, setPassword] = React.useState('');
  const [mustChange, setMustChange] = React.useState(true);
  const [pending, startTransition] = React.useTransition();
  const formId = React.useId();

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
    <>
      <Button size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <KeyRound className="size-3.5" /> Password
      </Button>
      <ResponsiveDialog mobileDefaultHeight={0.55}
        open={open}
        onOpenChange={setOpen}
        title={`Reset the password for ${name}`}
        description="Their existing sessions are signed out immediately — that is the point of a reset."
        maxWidth="max-w-md"
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button form={formId} type="submit" loading={pending}>
              Reset password
            </Button>
          </>
        }
      >
        <form id={formId} onSubmit={submit} className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="new-password">New password</Label>
            <Input id="new-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} minLength={8} required />
            <p className="text-xs text-muted-foreground">At least 8 characters, mixing letters and numbers.</p>
          </div>
          <label className="flex items-center gap-2 text-xs">
            <Checkbox checked={mustChange} onCheckedChange={(checked) => setMustChange(checked === true)} />
            Force a change at their next sign-in
          </label>
        </form>
      </ResponsiveDialog>
    </>
  );
}
