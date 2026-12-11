import { useMemo, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { FlashList } from '@shopify/flash-list';
import { ApiError } from '@/api/client';
import { formatDate } from '@/lib';
import { useEmployees, useSaveEmployee, useToggleEmployee, type AdminEmployee } from '@/features/admin/api';
import { AppHeader } from '@/components/shared/layout';
import { Badge, Sheet, Spinner } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';
import { Checkbox, Field, Input, Select } from '@/components/ui/inputs';
import { SearchBar } from '@/components/shared/controls';
import { EmptyState, ErrorState } from '@/components/shared/states';

const EMPTY_FORM = {
  name: '',
  phone: '',
  email: '',
  address: '',
  designation: '',
  joinDate: '',
  userId: '' as string | null,
  isActive: true,
};

export default function AdminEmployeesScreen() {
  const employees = useEmployees();
  const save = useSaveEmployee();

  const [search, setSearch] = useState('');
  const [sheetOpen, setSheetOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [error, setError] = useState<string | null>(null);

  const rows = useMemo(() => {
    const all = employees.data?.employees ?? [];
    if (!search.trim()) return all;
    const q = search.trim().toLowerCase();
    return all.filter((row) => row.name.toLowerCase().includes(q) || (row.designation ?? '').toLowerCase().includes(q));
  }, [employees.data, search]);

  const openCreate = () => {
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
    setSheetOpen(true);
  };

  const openEdit = (employee: AdminEmployee) => {
    setEditingId(employee.id);
    setForm({
      name: employee.name,
      phone: employee.phone ?? '',
      email: employee.email ?? '',
      address: employee.address ?? '',
      designation: employee.designation ?? '',
      joinDate: employee.joinDate ?? '',
      userId: employee.userId ?? null,
      isActive: employee.isActive,
    });
    setError(null);
    setSheetOpen(true);
  };

  const submit = async () => {
    setError(null);
    if (form.name.trim().length < 2) {
      setError('Enter the employee name.');
      return;
    }
    try {
      await save.mutateAsync({
        employeeId: editingId ?? undefined,
        name: form.name.trim(),
        phone: form.phone.trim() || null,
        email: form.email.trim() || null,
        address: form.address.trim() || null,
        designation: form.designation.trim() || null,
        joinDate: form.joinDate.trim() || null,
        userId: form.userId,
        isActive: form.isActive,
      });
      setSheetOpen(false);
    } catch (err) {
      if (err instanceof ApiError) {
        const firstField = err.fieldErrors ? Object.values(err.fieldErrors)[0]?.[0] : undefined;
        setError(firstField ? `${err.message} — ${firstField}` : err.message);
      } else {
        setError('Could not save the employee.');
      }
    }
  };

  if (employees.isLoading) {
    return (
      <View className="flex-1 bg-background">
        <AppHeader title="Employees" />
        <Spinner />
      </View>
    );
  }

  return (
    <View className="flex-1 bg-background">
      <AppHeader
        title="Employees"
        subtitle={`${employees.data?.employees.length ?? 0} records`}
        right={
          <Button size="sm" onPress={openCreate}>
            New
          </Button>
        }
      />
      <View className="bg-card border-b border-border px-4 pb-3">
        <SearchBar value={search} onChange={setSearch} placeholder="Search name or designation…" />
      </View>

      {employees.isError ? (
        <ErrorState error={employees.error} onRetry={() => employees.refetch()} />
      ) : rows.length === 0 ? (
        <EmptyState title="No employees" message="Add staff records and optionally link a user account." />
      ) : (
        <FlashList
          data={rows}
          keyExtractor={(item) => item.id}
          contentContainerStyle={{ padding: 16 }}
          refreshControl={<RefreshControl refreshing={employees.isRefetching} onRefresh={() => { employees.refetch().catch(() => undefined); }} />}
          renderItem={({ item }) => {
            return (
              <View className="mb-2.5 rounded-2xl border border-border bg-card p-3.5 gap-1.5">
                <View className="flex-row items-center justify-between gap-2">
                  <UText className="font-bold flex-1">{item.name}</UText>
                  <Badge tone={item.isActive ? 'success' : 'neutral'}>{item.isActive ? 'Active' : 'Inactive'}</Badge>
                </View>
                <UText variant="caption">
                  {item.designation || 'No designation'}
                  {item.joinDate ? ` · joined ${formatDate(item.joinDate.slice(0, 10))}` : ''}
                </UText>
                <UText variant="caption">
                  {item.phone || '—'}
                  {item.email ? ` · ${item.email}` : ''}
                </UText>
                {item.user && <UText variant="caption">Linked user: {item.user.username}</UText>}
                <View className="flex-row gap-2 pt-1">
                  <Button size="sm" variant="outline" onPress={() => openEdit(item)}>
                    Edit
                  </Button>
                  <ToggleEmployeeButton employee={item} />
                </View>
              </View>
            );
          }}
        />
      )}

      <Sheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={editingId ? 'Edit employee' : 'New employee'}
        footer={
          <Button loading={save.isPending} onPress={() => { submit().catch(() => undefined); }}>
            Save employee
          </Button>
        }
      >
        <View className="gap-3">
          <Field label="Name" required>
            <Input value={form.name} onChangeText={(value) => setForm((current) => ({ ...current, name: value }))} />
          </Field>
          <Field label="Phone">
            <Input value={form.phone} onChangeText={(value) => setForm((current) => ({ ...current, phone: value }))} keyboardType="phone-pad" />
          </Field>
          <Field label="Email">
            <Input value={form.email} onChangeText={(value) => setForm((current) => ({ ...current, email: value }))} keyboardType="email-address" autoCapitalize="none" />
          </Field>
          <Field label="Designation">
            <Input value={form.designation} onChangeText={(value) => setForm((current) => ({ ...current, designation: value }))} />
          </Field>
          <Field label="Join date">
            <Input value={form.joinDate} onChangeText={(value) => setForm((current) => ({ ...current, joinDate: value }))} placeholder="YYYY-MM-DD" keyboardType="numbers-and-punctuation" />
          </Field>
          <Field label="Address">
            <Input value={form.address} onChangeText={(value) => setForm((current) => ({ ...current, address: value }))} />
          </Field>
          <Field label="Link user account" hint="Optional — connects this record to a login.">
            <Select
              value={form.userId}
              onChange={(value) => setForm((current) => ({ ...current, userId: (value as string) || null }))}
              options={[
                { value: '', label: 'No linked user' },
                ...(employees.data?.users ?? []).map((user) => ({ value: user.id, label: `${user.name} (${user.email})` })),
              ]}
              searchable
            />
          </Field>
          <Checkbox checked={form.isActive} onToggle={(checked) => setForm((current) => ({ ...current, isActive: checked }))} label="Active" />
          {error && <UText className="text-destructive text-sm">{error}</UText>}
        </View>
      </Sheet>
    </View>
  );
}

function ToggleEmployeeButton({ employee }: { employee: AdminEmployee }) {
  const toggle = useToggleEmployee(employee.id);
  return (
    <Button
      size="sm"
      variant="ghost"
      loading={toggle.isPending}
      onPress={() =>
        toggle.mutate(!employee.isActive, {
          onError: () => undefined,
        })
      }
    >
      {employee.isActive ? 'Deactivate' : 'Activate'}
    </Button>
  );
}
