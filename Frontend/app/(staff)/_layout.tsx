import { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { readStoredSession, supabase } from '../../lib/supabase';
import { ErrorState } from '../../components/ErrorState';
import { Colors } from '../../lib/constants';

/**
 * Only decides where to send people. What staff may actually see is enforced
 * by the server, which re-checks the staff member on every request.
 */
export default function StaffLayout() {
  const router = useRouter();
  const [state, setState] = useState<'checking' | 'offline' | 'ok'>('checking');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    void readStoredSession().then((stored) => {
      if (cancelled) return;
      if (stored.status === 'offline') setState('offline');
      else if (stored.status === 'none') router.replace('/(auth)/login');
      else if ((stored.session.user.user_metadata as any)?.role !== 'staff') router.replace('/');
      else setState('ok');
    });
    return () => { cancelled = true; };
  }, [router, attempt]);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') router.replace('/(auth)/login');
    });
    return () => subscription.unsubscribe();
  }, [router]);

  if (state !== 'ok') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: Colors.background }}>
        {state === 'offline'
          ? <ErrorState onRetry={() => { setState('checking'); setAttempt((n) => n + 1); }} />
          : <ActivityIndicator size="large" color={Colors.primary} />}
      </View>
    );
  }
  return <Stack screenOptions={{ headerShown: false }} />;
}
