import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { ShieldCheck, Users, UserSquare2 } from 'lucide-react-native';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { UText } from '@/components/ui/primitives';

const ENTRIES = [
  { href: '/admin/users', title: 'Users', description: 'Accounts, roles & store access', icon: Users, permission: 'users.manage' },
  { href: '/admin/roles', title: 'Roles', description: 'Permission grants per role', icon: ShieldCheck, permission: 'roles.manage' },
  { href: '/admin/employees', title: 'Employees', description: 'Staff records & user links', icon: UserSquare2, permission: 'employees.manage' },
] as const;

export default function AdminHubScreen() {
  const me = useAuth((s) => s.me);
  const visible = ENTRIES.filter((entry) => can(me, entry.permission));

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Administration" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <SectionCard title="Manage">
          {visible.map((entry) => (
            <Pressable
              key={entry.href}
              onPress={() => router.push(entry.href as never)}
              className="flex-row items-center gap-3 rounded-xl border border-border p-3.5 active:bg-muted"
            >
              <View className="h-10 w-10 rounded-xl bg-primary/10 items-center justify-center">
                <entry.icon size={18} color="#1D4ED8" />
              </View>
              <View className="flex-1 gap-0.5">
                <UText className="font-semibold">{entry.title}</UText>
                <UText variant="caption">{entry.description}</UText>
              </View>
            </Pressable>
          ))}
          {visible.length === 0 && <UText variant="caption">Your role has no administration permissions.</UText>}
        </SectionCard>
      </ScrollView>
    </View>
  );
}
