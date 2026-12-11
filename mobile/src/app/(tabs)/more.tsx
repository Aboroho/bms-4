import { Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import {
  Banknote,
  Bell,
  Building2,
  History,
  LayoutGrid,
  LogOut,
  RefreshCw,
  ScrollText,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Truck,
  User,
  Users,
  UserSquare2,
} from 'lucide-react-native';
import { can, type PermissionKey } from '@/lib/permissions';
import { useAuth } from '@/store/auth';
import { AppHeader, SectionCard } from '@/components/shared/layout';
import { Badge } from '@/components/ui/overlays';
import { Button, UText } from '@/components/ui/primitives';

type Entry = {
  href: string;
  title: string;
  description: string;
  icon: typeof User;
  permission?: PermissionKey;
};

const SECTIONS: Array<{ title: string; entries: Entry[] }> = [
  {
    title: 'Sales',
    entries: [
      { href: '/customers', title: 'Customers', description: 'Directory & order history', icon: Users, permission: 'customers.view' },
      { href: '/returns', title: 'Returns', description: 'Return entries across orders', icon: RefreshCw, permission: 'returns.manage' },
      { href: '/payments', title: 'Payments', description: 'Courier settlements & COD', icon: Banknote, permission: 'payments.view' },
    ],
  },
  {
    title: 'Operations',
    entries: [
      { href: '/purchases', title: 'Purchases', description: 'Supplier receipts & stock-in', icon: ShoppingCart, permission: 'purchases.view' },
      { href: '/suppliers', title: 'Suppliers', description: 'Vendor directory', icon: Building2, permission: 'suppliers.view' },
      { href: '/transfers', title: 'Transfers', description: 'Inter-store stock movement', icon: Truck, permission: 'transfers.view' },
      { href: '/inventory/adjustments', title: 'Adjustments', description: 'Stock adjustment ledger', icon: History, permission: 'inventory.view' },
    ],
  },
  {
    title: 'Insight',
    entries: [
      { href: '/reports', title: 'Reports', description: 'Run, export & drill down', icon: ScrollText, permission: 'reports.view' },
      { href: '/activity', title: 'Activity', description: 'Audit trail', icon: History, permission: 'activity.view' },
      { href: '/notifications', title: 'Notifications', description: 'Operational alerts', icon: Bell },
    ],
  },
  {
    title: 'Administration',
    entries: [
      { href: '/admin', title: 'Users & roles', description: 'Accounts, roles, employees', icon: ShieldCheck, permission: 'users.manage' },
      { href: '/settings', title: 'Settings', description: 'General, catalogue, courier', icon: Settings, permission: 'settings.manage' },
      { href: '/profile', title: 'Profile', description: 'Your account & permissions', icon: User },
    ],
  },
];

export default function MoreScreen() {
  const me = useAuth((s) => s.me);
  const signOut = useAuth((s) => s.signOut);

  return (
    <View className="flex-1 bg-background">
      <AppHeader title="More" subtitle={me?.name} right={me?.role?.isAdministrator ? <Badge tone="info">Admin</Badge> : undefined} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 40 }}>
        {SECTIONS.map((section) => {
          const entries = section.entries.filter((entry) => !entry.permission || can(me, entry.permission));
          if (entries.length === 0) return null;
          return (
            <SectionCard key={section.title} title={section.title}>
              {entries.map((entry) => (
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
            </SectionCard>
          );
        })}

        <Button
          variant="destructive"
          icon={<LogOut size={16} color="#FFFFFF" />}
          onPress={() => {
            signOut().catch(() => undefined);
          }}
        >
          Sign out
        </Button>
        <UText variant="caption" className="text-center">
          ROMS mobile · backend authorization applies to every action
        </UText>
      </ScrollView>
    </View>
  );
}
