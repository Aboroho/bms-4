import { useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { ApiError } from '@/api/client';
import { formatDateTime } from '@/lib';
import { useAdminUsers, useCreateUser, useResetUserPassword, useUpdateUser, type AdminUser } from '@/features/admin/api';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Badge, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Select } from '@/components/ui/inputs';
import { SearchBar } from '@/components/shared/controls';
import { EmptyState, ErrorState } from '@/components/shared/states';

export default function AdminUsersScreen() {
  const users = useAdminUsers();
  const createUser = useCreateUser();

  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [resetFor, setResetFor] = useState<AdminUser | null>(null);
  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    email: '',
    username: '',
    phone: '',
    roleId: '',
    storeIds: [] as string[],
    password: '',
    mustChangePassword: true,
  });
  const [resetPassword, setResetPassword] = useState('');
  const [resetMustChange, setResetMustChange] = useState(true);
  const [editActive, setEditActive] = useState(true);

  const rows = useMemo(() => {
    const all = users.data?.users ?? [];
    if (!search.trim()) return all;
    const q = search.trim().toLowerCase();
    return all.filter((user) => user.name.toLowerCase().includes(q) || user.email.toLowerCase().includes(q) || user.username.toLowerCase().includes(q));
  }, [users.data, search]);

  const openCreate = () => {
    setForm({ name: '', email: '', username: '', phone: '', roleId: users.data?.roles[0]?.id ?? '', storeIds: [], password: '', mustChangePassword: true });
    setError(null);
    setCreateOpen(true);
  };

  const submitCreate = async () => {
    setError(null);
    try {
      await createUser.mutateAsync({
        name: form.name.trim(),
        email: form.email.trim().toLowerCase(),
        username: form.username.trim(),
        phone: form.phone.trim() || null,
        roleId: form.roleId,
        storeIds: form.storeIds,
        password: form.password,
        mustChangePassword: form.mustChangePassword,
      });
      setCreateOpen(false);
    } catch (err) {
      if (err instanceof ApiError) {
        const firstField = err.fieldErrors ? Object.values(err.fieldErrors)[0]?.[0] : undefined;
        setError(firstField ? `${err.message} — ${firstField}` : err.message);
      } else {
        setError('Could not create the user.');
      }
    }
  };

  if (users.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Users" />
        <Spinner />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Users"
        subtitle={`${users.data?.users.length ?? 0} accounts`}
        right={
          <Button size="sm" onPress={openCreate}>
            New user
          </Button>
        }
      />
      <View className="bg-card border-b border-border px-4 pb-3">
        <SearchBar value={search} onChange={setSearch} placeholder="Search name, email, username…" />
      </View>

      {users.isError ? (
        <ErrorState error={users.error} onRetry={() => users.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title="No users" message="Create an integration or staff account." />
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16 }}
          refreshControl={<RefreshControl refreshing={users.isRefetching} onRefresh={() => { users.refetch().catch(() => undefined); }} />}
          renderItem={({ item }) => (
            <View className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold flex-1" numberOfLines={1}>
                  {item.name}
                </UText>
                <Badge tone={item.isActive ? 'success' : 'neutral'}>{item.isActive ? 'Active' : 'Disabled'}</Badge>
              </View>
              <UText variant="caption">
                {item.email} · @{item.username} · {item.role.name}
              </UText>
              <UText variant="caption">
                Stores: {item.stores.map((entry) => entry.store.name).join(', ') || 'none'}
                {item.lastLoginAt ? ` · last login ${formatDateTime(item.lastLoginAt)}` : ''}
              </UText>
              <View className="flex-row gap-2 pt-1">
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => {
                    setEditing(item);
                    setEditActive(item.isActive);
                    setError(null);
                  }}
                >
                  Edit
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  onPress={() => {
                    setResetFor(item);
                    setResetPassword('');
                    setResetMustChange(true);
                    setError(null);
                  }}
                >
                  Reset password
                </Button>
              </View>
            </View>
          )}
        />
      )}

      {/* Create */}
      <Sheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New user"
        footer={
          <Button loading={createUser.isPending} onPress={() => { submitCreate().catch(() => undefined); }}>
            Create user
          </Button>
        }
      >
        <View className="gap-3">
          <Field label="Name" required>
            <Input value={form.name} onChangeText={(value) => setForm((current) => ({ ...current, name: value }))} />
          </Field>
          <Field label="Email" required>
            <Input value={form.email} onChangeText={(value) => setForm((current) => ({ ...current, email: value }))} keyboardType="email-address" autoCapitalize="none" />
          </Field>
          <Field label="Username" required hint="Letters, numbers, dot, dash or underscore.">
            <Input value={form.username} onChangeText={(value) => setForm((current) => ({ ...current, username: value }))} autoCapitalize="none" />
          </Field>
          <Field label="Phone">
            <Input value={form.phone} onChangeText={(value) => setForm((current) => ({ ...current, phone: value }))} keyboardType="phone-pad" />
          </Field>
          <Field label="Role" required>
            <Select
              value={form.roleId || null}
              onChange={(value) => setForm((current) => ({ ...current, roleId: (value as string) ?? '' }))}
              options={(users.data?.roles ?? []).map((role) => ({ value: role.id, label: role.name }))}
            />
          </Field>
          <Field label="Stores" hint="Leave empty for no store access.">
            <View className="gap-1.5">
              {(users.data?.stores ?? []).map((store) => (
                <Checkbox
                  key={store.id}
                  checked={form.storeIds.includes(store.id)}
                  onToggle={(checked) =>
                    setForm((current) => ({
                      ...current,
                      storeIds: checked ? [...current.storeIds, store.id] : current.storeIds.filter((id) => id !== store.id),
                    }))
                  }
                  label={store.name}
                />
              ))}
            </View>
          </Field>
          <Field label="Password" required hint="At least 8 characters with letters and numbers.">
            <Input value={form.password} onChangeText={(value) => setForm((current) => ({ ...current, password: value }))} secureTextEntry />
          </Field>
          <Checkbox
            checked={form.mustChangePassword}
            onToggle={(checked) => setForm((current) => ({ ...current, mustChangePassword: checked }))}
            label="Require password change at first sign-in"
          />
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Edit */}
      <EditSheet
        user={editing}
        active={editActive}
        setActive={setEditActive}
        onClose={() => setEditing(null)}
        onError={(message) => setError(message)}
      />

      {/* Reset password */}
      <ResetSheet
        user={resetFor}
        onClose={() => setResetFor(null)}
        password={resetPassword}
        setPassword={setResetPassword}
        mustChange={resetMustChange}
        setMustChange={setResetMustChange}
        error={error}
      />
    </View>
  );
}

function EditSheet(props: {
  user: AdminUser | null;
  active: boolean;
  setActive: (value: boolean) => void;
  onClose: () => void;
  onError: (message: string) => void;
}) {
  const update = useUpdateUser(props.user?.id ?? '');
  return (
    <Sheet
      open={props.user !== null}
      onClose={props.onClose}
      title={props.user ? `Edit ${props.user.name}` : ''}
      footer={
        <Button
          loading={update.isPending}
          onPress={() => {
            if (!props.user) return;
            update.mutate(
              {
                name: props.user.name,
                phone: props.user.phone ?? null,
                roleId: props.user.role.id,
                storeIds: props.user.stores.map((entry) => entry.store.id),
                isActive: props.active,
              },
              {
                onSuccess: props.onClose,
                onError: (err) => props.onError(err instanceof ApiError ? err.message : 'Could not save.'),
              },
            );
          }}
        >
          Save
        </Button>
      }
    >
      <View className="gap-3">
        {props.user && (
          <>
            <UText variant="caption">
              {props.user.email} · @{props.user.username}
            </UText>
            <Checkbox checked={props.active} onToggle={props.setActive} label="Account active" />
            <UText variant="caption">Role and store assignment stay as they are — edit them through a new user creation if a move is needed.</UText>
          </>
        )}
      </View>
    </Sheet>
  );
}

function ResetSheet(props: {
  user: AdminUser | null;
  onClose: () => void;
  password: string;
  setPassword: (value: string) => void;
  mustChange: boolean;
  setMustChange: (value: boolean) => void;
  error: string | null;
}) {
  const reset = useResetUserPassword(props.user?.id ?? '');
  return (
    <Sheet
      open={props.user !== null}
      onClose={props.onClose}
      title={props.user ? `Reset ${props.user.name}'s password` : ''}
      footer={
        <Button
          loading={reset.isPending}
          onPress={() => {
            if (!props.user) return;
            reset.mutate(
              { password: props.password, mustChangePassword: props.mustChange },
              { onSuccess: props.onClose, onError: () => undefined },
            );
          }}
        >
          Reset password
        </Button>
      }
    >
      <View className="gap-3">
        <Field label="New password" required hint="At least 8 characters with letters and numbers.">
          <Input value={props.password} onChangeText={props.setPassword} secureTextEntry />
        </Field>
        <Checkbox checked={props.mustChange} onToggle={props.setMustChange} label="Require change at next sign-in" />
        <UText variant="caption">Resetting revokes every existing session for this user.</UText>
        {props.error && <UText className="text-destructive text-sm">{props.error}</UText>}
      </View>
    </Sheet>
  );
}
