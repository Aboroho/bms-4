import { Pressable, View } from 'react-native';
import { useRouter } from 'expo-router';
import { ChevronLeft } from 'lucide-react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { cn } from '@/lib/cn';
import { UText } from '@/components/ui/primitives';

/** Standard screen header with back navigation and optional right-side actions. */
export function AppHeader({
  title,
  subtitle,
  right,
  showBack = true,
  onBack,
  className,
  compact,
}: {
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  showBack?: boolean;
  onBack?: () => void;
  className?: string;
  compact?: boolean;
}) {
  const router = useRouter();
  const handleBack = onBack ?? (() => router.back());
  return (
    <SafeAreaView edges={['top']} className={cn('bg-background', className)} >
      <View className={cn('flex-row items-center gap-1 px-2 border-b border-border bg-card', compact ? 'py-2' : 'py-2.5')}>
        {showBack && (
          <Pressable
            onPress={handleBack}
            hitSlop={10}
            className="h-10 w-10 items-center justify-center rounded-xl active:bg-muted"
            accessibilityRole="button"
            accessibilityLabel="Go back"
          >
            <ChevronLeft size={24} color="#101828" />
          </Pressable>
        )}
        <View className={cn('flex-1 gap-0.5', showBack ? 'pr-1 pl-1' : 'pl-3')}>
          <UText variant="subtitle" numberOfLines={1}>
            {title}
          </UText>
          {subtitle != null && (
            <UText variant="caption" numberOfLines={1}>
              {subtitle}
            </UText>
          )}
        </View>
        {right && <View className="flex-row items-center gap-1 pr-2">{right}</View>}
      </View>
    </SafeAreaView>
  );
}

/** Small metric card used on the dashboard and detail screens. */
export function StatCard({
  label,
  value,
  tone = 'neutral',
  onPress,
  icon,
}: {
  label: string;
  value: string | number;
  tone?: 'neutral' | 'info' | 'success' | 'warning' | 'danger';
  onPress?: () => void;
  icon?: React.ReactNode;
}) {
  const toneText =
    tone === 'success' ? 'text-success' : tone === 'warning' ? 'text-warning' : tone === 'danger' ? 'text-destructive' : tone === 'info' ? 'text-info' : 'text-foreground';
  const body = (
    <>
      <View className="flex-row items-center justify-between gap-2">
        <UText variant="caption" numberOfLines={1} className="flex-1">
          {label}
        </UText>
        {icon}
      </View>
      <UText className={cn('text-xl font-bold mt-1', toneText)} numberOfLines={1}>
        {value}
      </UText>
    </>
  );
  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        className="flex-1 rounded-2xl border border-border bg-card p-3.5 active:bg-muted"
        style={({ pressed }) => (pressed ? { opacity: 0.85 } : null)}
      >
        {body}
      </Pressable>
    );
  }
  return <View className="flex-1 rounded-2xl border border-border bg-card p-3.5">{body}</View>;
}

/** Card section with a heading row (optional right-side action). */
export function SectionCard({
  title,
  action,
  children,
  className,
}: {
  title?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <View className={cn('rounded-2xl border border-border bg-card', className)}>
      {(title || action) && (
        <View className="flex-row items-center justify-between gap-2 px-4 pt-3.5 pb-1">
          {title != null && (
            <UText variant="label" className="flex-1">
              {title}
            </UText>
          )}
          {action}
        </View>
      )}
      <View className="px-4 py-3 gap-2.5">{children}</View>
    </View>
  );
}

/** Label/value row for detail screens. */
export function DetailRow({
  label,
  value,
  valueClassName,
  mono,
}: {
  label: string;
  value?: React.ReactNode;
  valueClassName?: string;
  mono?: boolean;
}) {
  if (value == null || value === '' || value === '—') return null;
  return (
    <View className="flex-row gap-3 py-1.5">
      <UText variant="caption" className="w-32 shrink-0 pt-0.5">
        {label}
      </UText>
      <UText className={cn('flex-1 font-medium', mono && 'font-mono', valueClassName)} selectable>
        {value}
      </UText>
    </View>
  );
}
