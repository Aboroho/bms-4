import { ActivityIndicator, Pressable, Text, View, type PressableProps, type TextProps, type ViewProps } from 'react-native';
import { cn } from '@/lib/cn';

/* ------------------------------------------------------------ typography */

type TextVariant = 'title' | 'subtitle' | 'body' | 'caption' | 'label' | 'mono';

const TEXT_VARIANTS: Record<TextVariant, string> = {
  title: 'text-xl font-bold text-foreground',
  subtitle: 'text-base font-semibold text-foreground',
  body: 'text-sm text-foreground',
  caption: 'text-xs text-muted-foreground',
  label: 'text-xs font-semibold text-muted-foreground uppercase tracking-wide',
  mono: 'text-sm text-foreground',
};

export function UText({
  variant = 'body',
  className,
  ...props
}: TextProps & { variant?: TextVariant }) {
  return <Text className={cn(TEXT_VARIANTS[variant], className)} {...props} />;
}

/* ---------------------------------------------------------------- button */

type ButtonVariant = 'primary' | 'secondary' | 'outline' | 'ghost' | 'destructive' | 'success';
type ButtonSize = 'sm' | 'md' | 'lg';

const BUTTON_VARIANTS: Record<ButtonVariant, string> = {
  primary: 'bg-primary',
  secondary: 'bg-muted',
  outline: 'bg-card border border-input',
  ghost: 'bg-transparent',
  destructive: 'bg-destructive',
  success: 'bg-success',
};

const BUTTON_TEXT: Record<ButtonVariant, string> = {
  primary: 'text-primary-foreground',
  secondary: 'text-foreground',
  outline: 'text-foreground',
  ghost: 'text-primary',
  destructive: 'text-destructive-foreground',
  success: 'text-primary-foreground',
};

const BUTTON_SIZES: Record<ButtonSize, string> = {
  sm: 'px-3 py-1.5 rounded-lg',
  md: 'px-4 py-2.5 rounded-xl',
  lg: 'px-5 py-3 rounded-xl',
};

const BUTTON_TEXT_SIZES: Record<ButtonSize, string> = {
  sm: 'text-xs',
  md: 'text-sm',
  lg: 'text-base',
};

export type ButtonProps = Omit<PressableProps, 'children'> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  /** Rendered before the label (18–20px icons pair well with md). */
  icon?: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  labelClassName?: string;
};

export function Button({
  variant = 'primary',
  size = 'md',
  loading = false,
  icon,
  disabled,
  className,
  labelClassName,
  children,
  ...props
}: ButtonProps) {
  const isDisabled = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      disabled={isDisabled}
      className={cn(
        'flex-row items-center justify-center gap-2',
        BUTTON_VARIANTS[variant],
        BUTTON_SIZES[size],
        isDisabled && 'opacity-50',
        className,
      )}
      style={({ pressed }) => (pressed && !isDisabled ? { opacity: 0.85 } : null)}
      {...props}
    >
      {loading ? (
        <ActivityIndicator size="small" color={variant === 'primary' || variant === 'destructive' || variant === 'success' ? '#FFFFFF' : '#1D4ED8'} />
      ) : (
        icon
      )}
      {children != null && (
        <Text className={cn('font-semibold', BUTTON_TEXT[variant], BUTTON_TEXT_SIZES[size], labelClassName)}>{children}</Text>
      )}
    </Pressable>
  );
}

/* ----------------------------------------------------------- icon button */

export type IconButtonProps = PressableProps & {
  icon: React.ReactNode;
  variant?: 'ghost' | 'outline' | 'secondary';
  size?: 'sm' | 'md';
  className?: string;
};

export function IconButton({ icon, variant = 'ghost', size = 'md', disabled, className, ...props }: IconButtonProps) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      className={cn(
        'items-center justify-center rounded-xl',
        size === 'sm' ? 'h-8 w-8' : 'h-10 w-10',
        variant === 'outline' && 'border border-input bg-card',
        variant === 'secondary' && 'bg-muted',
        disabled && 'opacity-50',
        className,
      )}
      style={({ pressed }) => (pressed && !disabled ? { opacity: 0.7 } : null)}
      {...props}
    >
      {icon}
    </Pressable>
  );
}

/* ----------------------------------------------------------------- views */

export function Card({ className, ...props }: ViewProps & { className?: string }) {
  return <View className={cn('rounded-2xl bg-card border border-border p-4', className)} {...props} />;
}

export function Separator({ className }: { className?: string }) {
  return <View className={cn('h-px bg-border', className)} />;
}
