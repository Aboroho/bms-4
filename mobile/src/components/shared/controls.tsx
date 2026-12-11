import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';
import { ChevronLeft, ChevronRight, Search, SlidersHorizontal, X } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { Badge, type Tone } from '@/components/ui/overlays';
import { Input } from '@/components/ui/inputs';
import { UText, Button } from '@/components/ui/primitives';
import { statusLabel, statusTone } from '@/lib/status';

/** Debounced search field used by every list screen. */
export function SearchBar({
  value,
  onChange,
  placeholder = 'Search…',
  onFilterPress,
  filterCount = 0,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  onFilterPress?: () => void;
  filterCount?: number;
}) {
  const [local, setLocal] = useState(value);

  // Adopt external resets (e.g. "clear filters") without clobbering typing.
  useEffect(() => {
    if (value !== local && value === '') setLocal('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    if (local === value) return;
    const timer = setTimeout(() => onChange(local), 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local]);

  return (
    <View className="flex-row gap-2">
      <Input
        value={local}
        onChangeText={setLocal}
        placeholder={placeholder}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        leftIcon={<Search size={18} color="#98A2B3" />}
        containerClassName="flex-1"
        clearButtonMode="while-editing"
      />
      {Boolean(local) && (
        <Pressable
          onPress={() => {
            setLocal('');
            onChange('');
          }}
          className="h-[46px] w-[46px] items-center justify-center rounded-xl border border-input bg-card active:bg-muted"
          accessibilityLabel="Clear search"
        >
          <X size={18} color="#667085" />
        </Pressable>
      )}
      {onFilterPress && (
        <Pressable
          onPress={onFilterPress}
          className="h-[46px] w-[46px] items-center justify-center rounded-xl border border-input bg-card active:bg-muted"
          accessibilityLabel="Filters"
        >
          <SlidersHorizontal size={18} color={filterCount > 0 ? '#1D4ED8' : '#667085'} />
          {filterCount > 0 && (
            <View className="absolute -top-1.5 -right-1.5 h-4 min-w-4 rounded-full bg-primary items-center justify-center px-1">
              <UText className="text-2xs font-bold text-primary-foreground">{filterCount}</UText>
            </View>
          )}
        </Pressable>
      )}
    </View>
  );
}

/** Prev/next pager for offset-paginated lists. */
export function ListPagination({
  page,
  pageSize,
  total,
  onChange,
}: {
  page: number;
  pageSize: number;
  total: number;
  onChange: (page: number) => void;
}) {
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <View className="flex-row items-center justify-between gap-2 py-3 px-1">
      <Button
        variant="outline"
        size="sm"
        disabled={page <= 1}
        onPress={() => onChange(page - 1)}
        icon={<ChevronLeft size={16} color="#101828" />}
      >
        Prev
      </Button>
      <UText variant="caption">
        Page {page} of {pageCount} · {total} total
      </UText>
      <Button
        variant="outline"
        size="sm"
        disabled={page >= pageCount}
        onPress={() => onChange(page + 1)}
        labelClassName="mr-0"
      >
        Next
        <ChevronRight size={16} color="#101828" style={{ marginLeft: 2 }} />
      </Button>
    </View>
  );
}

/** Status pill that looks up labels and tones automatically. */
export function StatusBadge({
  status,
  tone,
  label,
  className,
}: {
  status: string;
  tone?: Tone;
  label?: string;
  className?: string;
}) {
  return (
    <Badge tone={tone ?? statusTone(status)} className={className}>
      {label ?? statusLabel(status)}
    </Badge>
  );
}

/** Chip-style multi/single select used inside filter sheets. */
export function ChipSelect({
  options,
  value,
  onChange,
  multiple = false,
}: {
  options: Array<{ value: string; label: string }>;
  value: string | string[] | null;
  onChange: (value: string | string[] | null) => void;
  multiple?: boolean;
}) {
  const selectedList = Array.isArray(value) ? value : value ? [value] : [];
  const toggle = (optionValue: string) => {
    if (!multiple) {
      onChange(optionValue === value ? null : optionValue);
      return;
    }
    const next = selectedList.includes(optionValue)
      ? selectedList.filter((item) => item !== optionValue)
      : [...selectedList, optionValue];
    onChange(next.length ? next : null);
  };
  return (
    <View className="flex-row flex-wrap gap-2">
      {options.map((option) => {
        const active = selectedList.includes(option.value);
        return (
          <Pressable
            key={option.value}
            onPress={() => toggle(option.value)}
            className={cn(
              'rounded-full border px-3.5 py-2',
              active ? 'bg-primary border-primary' : 'bg-card border-border active:bg-muted',
            )}
          >
            <UText className={cn('text-xs font-semibold', active ? 'text-primary-foreground' : 'text-muted-foreground')}>
              {option.label}
            </UText>
          </Pressable>
        );
      })}
    </View>
  );
}

/** Date field rendered as plain yyyy-MM-DD text input (no native picker dep). */
export function DateField({
  value,
  onChange,
  label,
  error,
}: {
  value: string;
  onChange: (value: string) => void;
  label?: string;
  error?: string | null;
}) {
  return (
    <View className="gap-1.5">
      {label != null && (
        <UText variant="label">{label}</UText>
      )}
      <Input
        value={value}
        onChangeText={(text) => onChange(text.trim())}
        placeholder="YYYY-MM-DD"
        keyboardType="numbers-and-punctuation"
        maxLength={10}
        error={Boolean(error)}
        autoCapitalize="none"
      />
      {error && (
        <UText variant="caption" className="text-destructive">
          {error}
        </UText>
      )}
    </View>
  );
}
