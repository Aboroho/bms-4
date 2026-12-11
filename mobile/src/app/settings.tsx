import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Bell, FileText, LayoutGrid, Settings, Truck } from 'lucide-react-native';
import { can } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { UText } from '@/components/ui/primitives';

const ENTRIES = [
  { href: '/settings/general', title: 'General', description: 'Business identity, formats, thresholds', icon: Settings, permission: 'settings.manage' },
  { href: '/settings/catalogue', title: 'Catalogue', description: 'Categories, brands, attributes', icon: LayoutGrid, permission: 'catalog_settings.manage' },
  { href: '/settings/courier', title: 'Courier', description: 'Provider accounts & webhooks', icon: Truck, permission: 'settings.manage' },
] as const;

export default function SettingsHubScreen() {
  const me = useAuth((s) => s.me);

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="Settings" />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12 }}>
        <SectionCard title="Configuration">
          {ENTRIES.filter((entry) => can(me, entry.permission)).map((entry) => (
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
          {ENTRIES.filter((entry) => can(me, entry.permission)).length === 0 && (
            <UText variant="caption">Your role has no settings permissions.</UText>
          )}
        </SectionCard>

        <SectionCard title="Account">
          <Pressable
            onPress={() => router.push('/notifications')}
            className="flex-row items-center gap-3 rounded-xl border border-border p-3.5 active:bg-muted"
          >
            <View className="h-10 w-10 rounded-xl bg-primary/10 items-center justify-center">
              <Bell size={18} color="#1D4ED8" />
            </View>
            <View className="flex-1 gap-0.5">
              <UText className="font-semibold">Notifications</UText>
              <UText variant="caption">Operational alerts</UText>
            </View>
          </Pressable>
          <Pressable
            onPress={() => router.push('/profile')}
            className="flex-row items-center gap-3 rounded-xl border border-border p-3.5 active:bg-muted"
          >
            <View className="h-10 w-10 rounded-xl bg-primary/10 items-center justify-center">
              <FileText size={18} color="#1D4ED8" />
            </View>
            <View className="flex-1 gap-0.5">
              <UText className="font-semibold">Profile</UText>
              <UText variant="caption">Your role, stores and password</UText>
            </View>
          </Pressable>
        </SectionCard>
      </ScrollView>
    </View>
  );
}
