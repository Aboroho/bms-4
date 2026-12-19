'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { Pencil, Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { MobileCreateFabButton } from '@/components/shared/mobile-create-fab';
import { Dialog, DialogTrigger } from '@/components/ui/dialog';
import { ResponsiveDialog } from '@/components/shared/responsive-dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { Checkbox } from '@/components/ui/checkbox';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { saveEmployeeAction } from '@/features/admin/server/actions';

export type EmployeeRecord = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  designation: string | null;
  joinDate: string | null;
  isActive: boolean;
  userId: string | null;
};

/**
 * Employee records are the HR side of a person, separate from the login they may
 * or may not have. Linking a user is optional and one-to-one.
 */
export function EmployeeDialog({
  employee,
  users,
  mode,
}: {
  employee?: EmployeeRecord;
  users: Array<{ id: string; name: string; email: string }>;
  mode: 'create' | 'edit';
}) {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState(employee?.name ?? '');
  const [phone, setPhone] = React.useState(employee?.phone ?? '');
  const [email, setEmail] = React.useState(employee?.email ?? '');
  const [address, setAddress] = React.useState(employee?.address ?? '');
  const [designation, setDesignation] = React.useState(employee?.designation ?? '');
  const [joinDate, setJoinDate] = React.useState(employee?.joinDate ?? '');
  const [userId, setUserId] = React.useState(employee?.userId ?? '');
  const [isActive, setIsActive] = React.useState(employee?.isActive ?? true);
  const [pending, startTransition] = React.useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      const result = await saveEmployeeAction({
        employeeId: employee?.id,
        name,
        phone,
        email,
        address,
        designation,
        joinDate,
        userId,
        isActive,
      });
      if (result.ok) {
        toast.success(mode === 'create' ? 'Employee added.' : 'Employee updated.');
        setOpen(false);
        router.refresh();
      } else {
        toast.error(result.fieldErrors ? Object.values(result.fieldErrors).flat()[0] ?? result.error : result.error);
      }
    });
  };

  return (
    <>
      <Dialog open={open} onOpenChange={setOpen}>
        {mode === 'create' ? (
          <>
            <DialogTrigger asChild>
              <Button className="hidden md:inline-flex">
                <Plus className="size-4" /> Add employee
              </Button>
            </DialogTrigger>
            <DialogTrigger asChild>
              <MobileCreateFabButton label="Add employee" />
            </DialogTrigger>
          </>
        ) : (
          <DialogTrigger asChild>
            <Button size="sm" variant="ghost">
              <Pencil className="size-3.5" /> Edit
            </Button>
          </DialogTrigger>
        )}
      </Dialog>
      {/*
       * Eleven fields and a date input: on a phone this has to be the bottom
       * drawer, where the footer stays reachable above the keyboard.
       */}
      <ResponsiveDialog mobileDefaultHeight={0.64}
        open={open}
        onOpenChange={setOpen}
        title={mode === 'create' ? 'Add an employee' : `Edit ${employee?.name}`}
        description="Contact details and the login they use, if they have one."
        footer={
          <>
            <Button type="button" variant="outline" onClick={() => setOpen(false)} disabled={pending}>
              Cancel
            </Button>
            <Button type="submit" form="employee-form" loading={pending}>
              {mode === 'create' ? 'Add employee' : 'Save changes'}
            </Button>
          </>
        }
      >
        <form id="employee-form" onSubmit={submit}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="employee-name">Full name</Label>
              <Input id="employee-name" value={name} onChange={(event) => setName(event.target.value)} maxLength={150} required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="employee-phone">Phone</Label>
              <Input id="employee-phone" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={30} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="employee-email">Email</Label>
              <Input id="employee-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={150} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="employee-designation">Designation</Label>
              <Input id="employee-designation" value={designation} onChange={(event) => setDesignation(event.target.value)} placeholder="e.g. Store Supervisor" maxLength={100} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="employee-join">Join date</Label>
              <Input id="employee-join" type="date" value={joinDate} onChange={(event) => setJoinDate(event.target.value)} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="employee-address">Address</Label>
              <Textarea id="employee-address" value={address} onChange={(event) => setAddress(event.target.value)} rows={2} maxLength={500} />
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <Label>Linked login (optional)</Label>
              <Select value={userId || 'none'} onValueChange={(value) => setUserId(value === 'none' ? '' : value)}>
                <SelectTrigger>
                  <SelectValue placeholder="No login linked" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No login linked</SelectItem>
                  {users.map((user) => (
                    <SelectItem key={user.id} value={user.id}>
                      {user.name} · {user.email}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            {mode === 'edit' ? (
              <label className="flex items-center gap-2 text-xs sm:col-span-2">
                <Checkbox checked={isActive} onCheckedChange={(checked) => setIsActive(checked === true)} />
                Currently employed
              </label>
            ) : null}
          </div>
        </form>
      </ResponsiveDialog>
    </>
  );
}
