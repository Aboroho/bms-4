import { useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { ApiError } from '@/api/client';
import { PERMISSION_CATALOG, type PermissionKey } from '@/lib/permissions';
import { useCreateRole, useRoles, useUpdateRole, type AdminRole } from '@/features/admin/api';
import { AppHeader } from '@/components/shared/layout';
import { Badge, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Textarea } from '@/components/ui/inputs';
import { EmptyState, ErrorState } from '@/components/shared/states';

const GROUPS = [...new Set(PERMISSION_CATALOG.map((entry) => entry.group))];

export default function AdminRolesScreen() {
  const roles = useRoles();
  const createRole = useCreateRole();

  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<AdminRole | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [permissions, setPermissions] = useState<Set<string>>(new Set());

  const openCreate = () => {
    setName('');
    setDescription('');
    setPermissions(new Set());
    setError(null);
    setCreateOpen(true);
  };

  const openEdit = (role: AdminRole) => {
    setName(role.name);
    setDescription(role.description ?? '');
    setPermissions(new Set(role.rolePermissions.map((entry) => entry.permission.key)));
    setError(null);
    setEditing(role);
  };

  const togglePermission = (key: string) => {
    setPermissions((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  if (roles.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Roles" />
        <Spinner />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Roles"
        subtitle={`${roles.data?.length ?? 0} roles`}
        right={
          <Button size="sm" onPress={openCreate}>
            New role
          </Button>
        }
      />

      {roles.isError ? (
        <ErrorState error={roles.error} onRetry={() => roles.refetch()} />
      ) : (roles.data ?? []).length === 0 ? (
        <EmptyState title="No roles" message="Create a role to grant scoped permissions." />
      ) : (
        <FlashList
          data={roles.data ?? []}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16 }}
          refreshControl={<RefreshControl refreshing={roles.isRefetching} onRefresh={() => { roles.refetch().catch(() => undefined); }} />}
          renderItem={({ item }) => (
            <View className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5">
              <View className="flex-row items-center justify-between gap-2">
                <UText className="font-bold flex-1">{item.name}</UText>
                <View className="flex-row gap-1.5">
                  {item.isAdministrator && <Badge tone="info">Admin</Badge>}
                  {item.isSystem && <Badge tone="neutral">System</Badge>}
                </View>
              </View>
              {item.description && <UText variant="caption">{item.description}</UText>}
              <UText variant="caption">
                {item.rolePermissions.length} grants · {item._count?.users ?? 0} users · v{item.version}
              </UText>
              <Button size="sm" variant="outline" className="self-start" onPress={() => openEdit(item)}>
                Edit permissions
              </Button>
            </View>
          )}
        />
      )}

      {/* Create */}
      <Sheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="New role"
        footer={
          <Button
            loading={createRole.isPending}
            onPress={() => {
              setError(null);
              if (name.trim().length < 2) {
                setError('Enter a role name.');
                return;
              }
              createRole.mutate(
                { name: name.trim(), description: description.trim() || null, permissions: [...permissions] },
                { onSuccess: () => setCreateOpen(false), onError: (err) => setError(err instanceof ApiError ? err.message : 'Could not create.') },
              );
            }}
          >
            Create role
          </Button>
        }
      >
        <View className="gap-3">
          <Field label="Name" required>
            <Input value={name} onChangeText={setName} />
          </Field>
          <Field label="Description">
            <Textarea value={description} onChangeText={setDescription} maxLength={500} />
          </Field>
          <PermissionPicker selected={permissions} onToggle={togglePermission} />
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>

      {/* Edit */}
      <EditRoleSheet
        role={editing}
        onClose={() => setEditing(null)}
        name={name}
        setName={setName}
        description={description}
        setDescription={setDescription}
        permissions={permissions}
        togglePermission={togglePermission}
        error={error}
        setError={setError}
      />
    </View>
  );
}

function PermissionPicker({ selected, onToggle }: { selected: Set<string>; onToggle: (key: string) => void }) {
  return (
    <View className="gap-3">
      <UText variant="caption">{selected.size} selected</UText>
      {GROUPS.map((group) => (
        <View key={group} className="gap-1.5">
          <UText className="text-sm font-semibold">{group}</UText>
          {PERMISSION_CATALOG.filter((entry) => entry.group === group).map((entry) => (
            <Checkbox
              key={entry.key}
              checked={selected.has(entry.key)}
              onToggle={() => onToggle(entry.key)}
              label={entry.label}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function EditRoleSheet(props: {
  role: AdminRole | null;
  onClose: () => void;
  name: string;
  setName: (value: string) => void;
  description: string;
  setDescription: (value: string) => void;
  permissions: Set<string>;
  togglePermission: (key: string) => void;
  error: string | null;
  setError: (value: string | null) => void;
}) {
  const update = useUpdateRole(props.role?.id ?? '');
  return (
    <Sheet
      open={props.role !== null}
      onClose={props.onClose}
      title={props.role ? `Edit ${props.role.name}` : ''}
      footer={
        <Button
          loading={update.isPending}
          onPress={() => {
            if (!props.role) return;
            if (props.name.trim().length < 2) {
              props.setError('Enter a role name.');
              return;
            }
            update.mutate(
              {
                name: props.name.trim(),
                description: props.description.trim() || null,
                permissions: [...props.permissions] as PermissionKey[],
                expectedVersion: props.role.version,
              },
              {
                onSuccess: props.onClose,
                onError: (err) => props.setError(err instanceof ApiError ? err.message : 'Could not save.'),
              },
            );
          }}
        >
          Save role
        </Button>
      }
    >
      <View className="gap-3">
        <Field label="Name" required>
          <Input value={props.name} onChangeText={props.setName} />
        </Field>
        <Field label="Description">
          <Textarea value={props.description} onChangeText={props.setDescription} maxLength={500} />
        </Field>
        <UText variant="caption">Version {props.role?.version} is checked — reload if someone else edited it.</UText>
        <PermissionPicker selected={props.permissions} onToggle={props.togglePermission} />
        {props.error && <UText className="text-destructive text-sm">{props.error}</UText>}
      </View>
    </Sheet>
  );
}
