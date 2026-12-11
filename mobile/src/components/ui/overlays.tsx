import { ActivityIndicator, Modal, Pressable, ScrollView, View } from 'react-native';
import { X } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { UText, Button } from './primitives';

/* ------------------------------------------------------------------ badge */

export type Tone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONE_CLASSES: Record<Tone, string> = {
  neutral: 'bg-muted border-border',
  info: 'bg-accent border-primary/20',
  success: 'bg-[#ECFDF3] border-[#ABEFC6]',
  warning: 'bg-[#FEF3F2] border-[#FECDCA]', // overridden per-tone below
  danger: 'bg-[#FEF3F2] border-[#FECDCA]',
};

const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-muted-foreground',
  info: 'text-info',
  success: 'text-success',
  warning: 'text-warning',
  danger: 'text-destructive',
};

export function Badge({
  tone = 'neutral',
  children,
  className,
  textClassName,
}: {
  tone?: Tone;
  children: React.ReactNode;
  className?: string;
  textClassName?: string;
}) {
  return (
    <View
      className={cn(
        'rounded-full border px-2 py-0.5 self-start',
        tone === 'warning' && 'bg-[#FFFAEB] border-[#FEC84B]',
        tone !== 'warning' && TONE_CLASSES[tone],
        className,
      )}
    >
      <UText className={cn('text-2xs font-semibold', TONE_TEXT[tone], textClassName)}>{children}</UText>
    </View>
  );
}

/* ------------------------------------------------------------------ tabs */

export function SegmentedTabs({
  value,
  onChange,
  options,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string; count?: number }>;
  className?: string;
}) {
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerClassName={cn('gap-2', className)}>
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            onPress={() => onChange(option.value)}
            className={cn(
              'flex-row items-center gap-1.5 rounded-full border px-3.5 py-2',
              active ? 'bg-primary border-primary' : 'bg-card border-border',
            )}
          >
            <UText className={cn('text-xs font-semibold', active ? 'text-primary-foreground' : 'text-muted-foreground')}>
              {option.label}
              {option.count != null ? ` ${option.count}` : ''}
            </UText>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}

export function Tabs({
  value,
  onChange,
  tabs,
}: {
  value: string;
  onChange: (value: string) => void;
  tabs: Array<{ value: string; label: string }>;
}) {
  return (
    <View className="flex-row border-b border-border">
      {tabs.map((tab) => {
        const active = tab.value === value;
        return (
          <Pressable
            key={tab.value}
            onPress={() => onChange(tab.value)}
            className={cn('flex-1 items-center py-3 border-b-2', active ? 'border-primary' : 'border-transparent')}
          >
            <UText className={cn('text-sm', active ? 'text-primary font-semibold' : 'text-muted-foreground')}>
              {tab.label}
            </UText>
          </Pressable>
        );
      })}
    </View>
  );
}

/* ---------------------------------------------------------- bottom sheet */

export function Sheet({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <View className="flex-1 bg-black/40 justify-end">
        <Pressable className="flex-1" onPress={onClose} accessibilityLabel="Close sheet" />
        <View className="bg-card rounded-t-3xl max-h-[88%] pb-8 pt-4">
          <View className="flex-row items-center justify-between px-5 pb-3">
            <UText variant="subtitle" className="flex-1">
              {title}
            </UText>
            <Pressable onPress={onClose} hitSlop={12} className="p-1">
              <X size={20} color="#667085" />
            </Pressable>
          </View>
          <ScrollView
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 16 }}
            showsVerticalScrollIndicator={false}
          >
            {children}
          </ScrollView>
          {footer && <View className="px-5 pt-2 gap-2">{footer}</View>}
        </View>
      </View>
    </Modal>
  );
}

/* ---------------------------------------------------------------- dialog */

export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Modal visible={open} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable className="flex-1 bg-black/40 items-center justify-center px-6" onPress={onClose}>
        <Pressable className="w-full max-w-md bg-card rounded-2xl p-5 gap-3" onPress={(e) => e.stopPropagation()}>
          {title != null && <UText variant="subtitle">{title}</UText>}
          {children}
          {footer}
        </Pressable>
      </Pressable>
    </Modal>
  );
}

/** Confirmation for sensitive/irreversible actions. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirm',
  destructive = false,
  loading = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  message: string;
  confirmLabel?: string;
  destructive?: boolean;
  loading?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancel} title={title}>
      <UText className="text-muted-foreground">{message}</UText>
      <View className="flex-row gap-2 justify-end mt-2">
        <Button variant="outline" size="md" onPress={onCancel} disabled={loading}>
          Cancel
        </Button>
        <Button variant={destructive ? 'destructive' : 'primary'} size="md" loading={loading} onPress={onConfirm}>
          {confirmLabel}
        </Button>
      </View>
    </Dialog>
  );
}

/* ------------------------------------------------------------ indicators */

export function Spinner({ className }: { className?: string }) {
  return (
    <View className={cn('items-center justify-center py-6', className)}>
      <ActivityIndicator size="small" color="#1D4ED8" />
    </View>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <View className={cn('rounded-lg bg-muted animate-pulse', className)} />;
}
