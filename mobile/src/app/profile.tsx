import { ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { KeyRound, LogOut, Store } from 'lucide-react-native';
import { can } from '@/lib/permissions';
import { useStoreContext } from '@/features/stores/api';
import { useAuth } from '@/store/auth';
import { AppHeader, DetailRow, SectionCard } from '@/components/shared/layout';
import { Button, UText } from '@/components/ui/primitives';
import { Select } from '@/components/ui/inputs';

export default function ProfileScreen() {
  const me = useAuth((s) => s.me);
  const signOut = useAuth((s) => s.signOut);
  const storeContext = useStoreContext();

  if (!me) return null;

  const granted = new Set(me.permissions ?? []);
  const grouped = new Map<string, string[]>();
  for (const key of me.permissions ?? []) {
    const prefix = key.split('.')[0] ?? 'other';
    const list = grouped.get(prefix) ?? [];
    list.push(key);
    grouped.set(prefix, list);
  }
  const groups = [...grouped.entries()].map(([group, keys]) => ({ group, keys }));

  const storeOptions = [
    ...(storeContext.isAllStores || me.role?.isAdministrator ? [{ value: 'all', label: 'All stores' }] : []),
    ...storeContext.stores.map((store) => ({ value: store.id, label: store.name })),
  ];

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Profile" subtitle={me.email} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}>
        <SectionCard title="Account">
          <DetailRow label="Name" value={me.name} />
          <DetailRow label="Email" value={me.email} />
          <DetailRow label="Role" value={me.role?.name ?? '—'} />
          <DetailRow label="Password" value={me.mustChangePassword ? 'Change required at next sign-in' : 'Set'} />
        </SectionCard>

        <SectionCard title="Active store" action={<Store size={16} color="#667085" />}>
          <UText variant="caption">
            Every store-aware query passes this selector explicitly — bearer sessions have no store cookie.
          </UText>
          <Select
            value={storeContext.activeStoreId}
            onChange={(value) => storeContext.setActiveStore((value as string) || null)}
            options={storeOptions}
          />
          <Button variant="outline" size="sm" onPress={() => storeContext.setActiveStore(null)}>
            Reset to session default
          </Button>
        </SectionCard>

        <SectionCard title={`Permissions (${granted.size})`}>
          {groups.length === 0 && <UText variant="caption">Administrator — all permissions.</UText>}
          {groups.map((group) => (
            <View key={group.group} className="gap-1">
              <UText className="text-sm font-semibold">{group.group}</UText>
              <View className="flex-row flex-wrap gap-1.5">
                {group.keys.map((key) => (
                  <View key={key} className="rounded-full bg-muted px-2.5 py-1">
                    <UText className="text-[11px] text-muted-foreground">{key}</UText>
                  </View>
                ))}
              </View>
            </View>
          ))}
        </SectionCard>

        <SectionCard title="Security">
          <Button
            variant="outline"
            icon={<KeyRound size={16} color="#101828" />}
            onPress={() => router.push('/change-password')}
          >
            Change password
          </Button>
          <Button
            variant="destructive"
            icon={<LogOut size={16} color="#FFFFFF" />}
            onPress={() => {
              signOut().catch(() => undefined);
            }}
          >
            Sign out
          </Button>
        </SectionCard>

        {!can(me, 'orders.view') && (
          <UText variant="caption">Some modules are hidden because your role lacks their view permission.</UText>
        )}
      </ScrollView>
    </View>
  );
}
