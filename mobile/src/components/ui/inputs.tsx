import { useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  Switch as RNSwitch,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { Check, ChevronDown, X } from 'lucide-react-native';
import { cn } from '@/lib/cn';
import { UText } from './primitives';

/* ------------------------------------------------------------------ field */

export function Field({
  label,
  error,
  hint,
  required,
  children,
  className,
}: {
  label?: string;
  error?: string | null;
  hint?: string;
  required?: boolean;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <View className={cn('gap-1.5', className)}>
      {label != null && (
        <UText variant="label" className="text-muted-foreground">
          {label}
          {required ? <Text className="text-destructive"> *</Text> : null}
        </UText>
      )}
      {children}
      {Boolean(hint) && !error && <UText variant="caption">{hint}</UText>}
      {Boolean(error) && (
        <UText variant="caption" className="text-destructive">
          {error}
        </UText>
      )}
    </View>
  );
}

/* ------------------------------------------------------------------ input */

export type InputProps = TextInputProps & {
  error?: boolean;
  leftIcon?: React.ReactNode;
  rightIcon?: React.ReactNode;
  containerClassName?: string;
};

export function Input({ error, leftIcon, rightIcon, containerClassName, className, ...props }: InputProps) {
  return (
    <View
      className={cn(
        'flex-row items-center gap-2 rounded-xl border bg-card px-3.5 min-h-[46px]',
        error ? 'border-destructive' : 'border-input',
        containerClassName,
      )}
    >
      {leftIcon}
      <TextInput
        placeholderTextColor="#98A2B3"
        className={cn('flex-1 py-2.5 text-sm text-foreground', className)}
        {...props}
      />
      {rightIcon}
    </View>
  );
}

export function Textarea({ className, ...props }: InputProps) {
  return (
    <Input
      multiline
      textAlignVertical="top"
      containerClassName="min-h-[88px] items-start py-1"
      className={cn('py-2', className)}
      {...props}
    />
  );
}

/* -------------------------------------------------------------- checkbox */

export function Checkbox({
  checked,
  onToggle,
  label,
  disabled,
}: {
  checked: boolean;
  onToggle: (value: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <Pressable
      disabled={disabled}
      onPress={() => onToggle(!checked)}
      className="flex-row items-center gap-2.5 py-1"
      accessibilityRole="checkbox"
      accessibilityState={{ checked, disabled }}
    >
      <View
        className={cn(
          'h-5 w-5 rounded-md border items-center justify-center',
          checked ? 'bg-primary border-primary' : 'border-input bg-card',
          disabled && 'opacity-50',
        )}
      >
        {checked && <Check size={14} color="#FFFFFF" strokeWidth={3} />}
      </View>
      {label != null && <UText className="flex-1">{label}</UText>}
    </Pressable>
  );
}

export function SwitchField({
  checked,
  onToggle,
  label,
  disabled,
}: {
  checked: boolean;
  onToggle: (value: boolean) => void;
  label?: string;
  disabled?: boolean;
}) {
  return (
    <View className="flex-row items-center justify-between gap-3 py-1">
      {label != null && <UText className="flex-1">{label}</UText>}
      <RNSwitch
        value={checked}
        onValueChange={onToggle}
        disabled={disabled}
        trackColor={{ false: '#E4E7EC', true: '#93B4F5' }}
        thumbColor={checked ? '#1D4ED8' : '#F4F5F7'}
      />
    </View>
  );
}

/* ---------------------------------------------------------------- select */

export type SelectOption = { value: string; label: string; description?: string };

export function Select({
  value,
  onChange,
  options,
  placeholder = 'Select…',
  error,
  disabled,
  searchable = false,
  className,
}: {
  value: string | null | undefined;
  onChange: (value: string) => void;
  options: SelectOption[];
  placeholder?: string;
  error?: boolean;
  disabled?: boolean;
  searchable?: boolean;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = options.find((option) => option.value === value);
  const filtered = searchable && query.trim()
    ? options.filter((option) => option.label.toLowerCase().includes(query.trim().toLowerCase()))
    : options;

  return (
    <>
      <Pressable
        disabled={disabled}
        onPress={() => {
          setQuery('');
          setOpen(true);
        }}
        className={cn(
          'flex-row items-center justify-between gap-2 rounded-xl border bg-card px-3.5 min-h-[46px]',
          error ? 'border-destructive' : 'border-input',
          disabled && 'opacity-50',
          className,
        )}
        accessibilityRole="button"
      >
        <UText className={cn('flex-1', !selected && 'text-muted-foreground')} numberOfLines={1}>
          {selected?.label ?? placeholder}
        </UText>
        <ChevronDown size={18} color="#667085" />
      </Pressable>

      <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
        <Pressable className="flex-1 bg-black/40 justify-end" onPress={() => setOpen(false)}>
          <Pressable className="bg-card rounded-t-3xl max-h-[75%] pb-8 pt-3" onPress={(e) => e.stopPropagation()}>
            <View className="flex-row items-center justify-between px-4 pb-2">
              <UText variant="subtitle">{placeholder}</UText>
              <Pressable onPress={() => setOpen(false)} hitSlop={12} className="p-1">
                <X size={20} color="#667085" />
              </Pressable>
            </View>
            {searchable && (
              <View className="px-4 pb-2">
                <Input value={query} onChangeText={setQuery} placeholder="Search…" autoCorrect={false} />
              </View>
            )}
            <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingBottom: 12 }}>
              {filtered.length === 0 && (
                <UText className="px-4 py-6 text-center text-muted-foreground">No matches</UText>
              )}
              {filtered.map((option) => {
                const isSelected = option.value === value;
                return (
                  <Pressable
                    key={option.value}
                    onPress={() => {
                      onChange(option.value);
                      setOpen(false);
                    }}
                    className="flex-row items-center gap-3 px-4 py-3.5 bg-card active:bg-muted"
                  >
                    <View className="flex-1 gap-0.5">
                      <UText className={cn('flex-1', isSelected && 'text-primary font-semibold')} numberOfLines={1}>
                        {option.label}
                      </UText>
                      {option.description != null && (
                        <UText variant="caption" numberOfLines={1}>
                          {option.description}
                        </UText>
                      )}
                    </View>
                    {isSelected && <Check size={18} color="#1D4ED8" strokeWidth={2.5} />}
                  </Pressable>
                );
              })}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>
    </>
  );
}
