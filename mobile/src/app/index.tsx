import { router } from 'expo-router';
import { useEffect } from 'react';
import { useAuth } from '@/store/auth';

/** Entry redirect: the AuthGate owns the real routing decisions. */
export default function Index() {
  const status = useAuth((s) => s.status);
  useEffect(() => {
    if (status === 'signedOut') router.replace('/login');
    else if (status === 'signedIn') router.replace('/(tabs)');
  }, [status]);
  return null;
}
