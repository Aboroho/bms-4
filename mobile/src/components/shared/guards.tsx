import { useEffect } from 'react';
import { router, usePathname } from 'expo-router';
import { Spinner } from '@/components/ui/overlays';
import { View } from 'react-native';
import { useAuth } from '@/store/auth';
import { can, canAny, type PermissionKey } from '@/lib/permissions';

/**
 * Route-level auth gate used by the root layout.
 * Renders a spinner while hydrating; redirects to /login when signed out and
 * to /change-password when the account must rotate its password.
 */
export function AuthGate({ children }: { children: React.ReactNode }) {
  const status = useAuth((s) => s.status);
  const me = useAuth((s) => s.me);
  const pathname = usePathname();
  const signedIn = status === 'signedIn';

  const onLogin = pathname.startsWith('/login');
  const onPassword = pathname.startsWith('/change-password');

  useEffect(() => {
    if (status === 'loading') return;
    if (!signedIn && !onLogin) {
      router.replace('/login');
    } else if (signedIn && me?.mustChangePassword && !onPassword) {
      router.replace('/change-password');
    } else if (signedIn && me && !me.mustChangePassword && onPassword) {
      router.replace('/(tabs)');
    } else if (signedIn && onLogin) {
      router.replace('/(tabs)');
    }
  }, [status, signedIn, me, pathname, onLogin, onPassword]);

  if (status === 'loading') {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <Spinner />
      </View>
    );
  }
  if (!signedIn && !onLogin) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <Spinner />
      </View>
    );
  }
  if (signedIn && me?.mustChangePassword && !onPassword) {
    return (
      <View className="flex-1 items-center justify-center bg-background">
        <Spinner />
      </View>
    );
  }
  return <>{children}</>;
}

/** Conditional rendering helper — never the only guard (the API enforces too). */
export function PermissionGate({
  permission,
  anyOf,
  children,
  fallback = null,
}: {
  permission?: PermissionKey;
  anyOf?: PermissionKey[];
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  const me = useAuth((s) => s.me);
  const allowed = anyOf ? canAny(me, anyOf) : permission ? can(me, permission) : true;
  return <>{allowed ? children : fallback}</>;
}

/** Convenience hook: whether the current user holds a permission. */
export function usePermission(permission: PermissionKey): boolean {
  const me = useAuth((s) => s.me);
  return can(me, permission);
}

export function useAnyPermission(permissions: PermissionKey[]): boolean {
  const me = useAuth((s) => s.me);
  return canAny(me, permissions);
}
