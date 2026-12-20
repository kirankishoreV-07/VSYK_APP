import { useEffect, useRef, useState } from 'react';
import { Tabs, usePathname, useRouter } from 'expo-router';
import { BlurView } from 'expo-blur';
import { StyleSheet, Platform, View, ActivityIndicator, Text, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { readStoredSession, supabase } from '../../lib/supabase';
import { ErrorState } from '../../components/ErrorState';
import { Icon, type IconName } from '../../components/admin/ui';

/** `paths` are the pages that belong to a tab, so it stays lit on all of them. */
const MAIN_TABS: { name: string; title: string; icon: IconName; paths: string[] }[] = [
  { name: 'dashboard', title: 'Home', icon: 'home-variant', paths: ['/dashboard', '/reports', '/settings', '/deletion-requests'] },
  { name: 'customers', title: 'Customers', icon: 'account-group', paths: ['/customers'] },
  { name: 'groups/index', title: 'Chits', icon: 'cash-multiple', paths: ['/groups'] },
  { name: 'auctions/index', title: 'Auctions', icon: 'gavel', paths: ['/auctions'] },
  { name: 'collections/followups', title: 'Collections', icon: 'hand-coin', paths: ['/collections'] },
];

function parentPathForNestedAdminRoute(pathname: string): string | null {
  if (/^\/customers\/[^/]+\/(groups|payments|auctions)$/.test(pathname)) {
    return pathname.replace(/\/(groups|payments|auctions)$/, '');
  }
  if (/^\/customers\/[^/]+$/.test(pathname)) return '/customers';
  if (/^\/groups\/[^/]+\/members$/.test(pathname)) return pathname.replace(/\/members$/, '');
  if (/^\/groups\/[^/]+$/.test(pathname)) return '/groups';
  if (pathname === '/auctions/live') return '/auctions';
  if (pathname === '/reports' || pathname === '/settings') return '/dashboard';
  if (pathname === '/deletion-requests') return '/settings';
  if (pathname === '/collections/approvals') return '/collections/followups';
  if (pathname === '/collections/group') return '/collections/followups';
  return null;
}

function useWebAdminHistoryGuard() {
  const router = useRouter();
  const pathname = usePathname();
  const activePath = useRef(pathname);
  activePath.current = pathname;

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined') return;
    const handlePopState = () => {
      const parent = parentPathForNestedAdminRoute(activePath.current);
      if (parent && window.location.pathname !== parent) router.replace(parent as any);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, [router]);
}

// Guards every /(admin)/* screen: a Supabase Auth session alone is not
// enough (a logged-in member also has one) — admin status requires a row in
// admin_users, checked via RLS on every load so a revoked/never-admin
// session can never render admin screens even if the login screen was
// bypassed some other way.
function useAdminGuard() {
  const router = useRouter();
  const [checked, setChecked] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    async function check() {
      const stored = await readStoredSession();
      if (cancelled) return;
      if (stored.status === 'offline') {
        setFailed(true);
        return;
      }
      if (stored.status === 'none') {
        router.replace('/(auth)/login');
        return;
      }
      const { session } = stored;
      const { data: adminRow, error } = await supabase
        .from('admin_users')
        .select('id')
        .eq('id', session.user.id)
        .maybeSingle();
      if (cancelled) return;
      // Not being able to ask is not the same as not being an admin.
      if (error) {
        setFailed(true);
        return;
      }
      if (!adminRow) {
        router.replace('/(auth)/login');
        return;
      }
      setChecked(true);
    }
    check();
    return () => { cancelled = true; };
  }, [router, attempt]);

  // An expired or revoked session must not leave admin screens silently failing.
  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') router.replace('/(auth)/login');
    });
    return () => subscription.unsubscribe();
  }, [router]);

  return { checked, failed, retry: () => { setFailed(false); setAttempt((n) => n + 1); } };
}

export default function AdminLayout() {
  const pathname = usePathname();
  const narrow = useWindowDimensions().width < 350;
  const guard = useAdminGuard();
  const insets = useSafeAreaInsets();
  useWebAdminHistoryGuard();

  // Android draws the app behind its navigation bar: lift the bar and the
  // content by that much so nothing sits under the system buttons.
  const androidInset = Platform.OS === 'android' ? insets.bottom : 0;

  if (!guard.checked) {
    return (
      <View style={styles.loadingScreen}>
        {guard.failed
          ? <ErrorState onRetry={guard.retry} />
          : <ActivityIndicator size="large" color="#005E7D" />}
      </View>
    );
  }

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: androidInset
          ? [styles.tabBar, { height: 72 + androidInset, paddingBottom: androidInset }]
          : styles.tabBar,
        sceneStyle: androidInset ? { paddingBottom: androidInset } : undefined,
        // Expo Router registers every route below this layout with the tab
        // navigator. Default every discovered route to hidden, then opt the
        // five real top-level destinations back in below. This prevents
        // nested detail screens and colocated component files from being
        // squeezed into the Android tab bar.
        tabBarItemStyle: styles.hiddenTabItem,
        tabBarHideOnKeyboard: true,
        tabBarActiveTintColor: '#005E7D',
        tabBarInactiveTintColor: '#94A3B8',
        tabBarShowLabel: true,
        tabBarLabelStyle: styles.tabBarLabel,
        tabBarBackground: () =>
          Platform.OS === 'ios' ? (
            <BlurView intensity={95} tint="light" style={StyleSheet.absoluteFill} />
          ) : (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(255,255,255,0.97)' }]} />
          ),
      }}
    >
      {MAIN_TABS.map((tab) => {
        const active = tab.paths.some((path) => pathname === path || pathname.startsWith(`${path}/`));
        const color = active ? '#005E7D' : '#64748B';
        return (
          <Tabs.Screen
            key={tab.name}
            name={tab.name}
            options={{
              title: tab.title,
              tabBarAccessibilityLabel: tab.title,
              tabBarItemStyle: styles.visibleTabItem,
              tabBarIcon: () => (
                <View style={active ? styles.pill : styles.noPill}>
                  <Icon name={tab.icon} size={23} color={color} />
                </View>
              ),
              tabBarLabel: () => (
                <Text style={[styles.tabBarLabel, { color }, narrow && { fontSize: 9.5 }]} numberOfLines={1}>{tab.title}</Text>
              ),
            }}
            listeners={{ tabPress: () => Haptics.selectionAsync() }}
          />
        );
      })}

      {/* ── HIDDEN ROUTES ── */}
      <Tabs.Screen
        name="settings"
        options={{ href: null, title: 'Settings' }}
      />
      <Tabs.Screen
        name="deletion-requests"
        options={{ href: null, title: 'Deletion Requests' }}
      />
      <Tabs.Screen
        name="reports"
        options={{ href: null, title: 'Reports' }}
      />
      <Tabs.Screen
        name="collections/group"
        options={{ href: null, title: 'Group Follow-ups' }}
      />
      <Tabs.Screen
        name="collections/approvals"
        options={{ href: null, title: 'Staff Collections' }}
      />
      <Tabs.Screen
        name="auctions/live"
        options={{ href: null, title: 'Live Auction' }}
      />
      <Tabs.Screen
        name="groups/[id]"
        options={{ href: null, title: 'Group Detail' }}
      />
      <Tabs.Screen
        name="customers/[id]"
        options={{ href: null, title: 'Customer Detail' }}
      />
      <Tabs.Screen
        name="customers/[id]/groups"
        options={{ href: null, title: 'Customer Groups' }}
      />
      <Tabs.Screen
        name="customers/[id]/payments"
        options={{ href: null, title: 'Customer Payments' }}
      />
      <Tabs.Screen
        name="customers/[id]/auctions"
        options={{ href: null, title: 'Customer Auctions' }}
      />
    </Tabs>
  );
}

const styles = StyleSheet.create({
  loadingScreen: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#fff',
  },
  tabBar: {
    position: 'absolute',
    bottom: 0,
    elevation: 0,
    height: Platform.OS === 'ios' ? 90 : 72,
    borderTopWidth: 1,
    borderTopColor: 'rgba(226, 232, 240, 0.8)',
    backgroundColor: 'transparent',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    shadowColor: '#01789E',
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.1,
    shadowRadius: 30,
    paddingTop: 6,
    paddingHorizontal: 4,
  },
  tabBarLabel: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 11,
    marginTop: 2,
    marginBottom: Platform.OS === 'ios' ? 0 : 8,
  },
  hiddenTabItem: {
    display: 'none',
  },
  visibleTabItem: {
    display: 'flex',
  },
  pill: {
    backgroundColor: 'rgba(0, 94, 125, 0.12)',
    borderRadius: 12,
    // iOS gives the icon a 31-point box; fixed sizes keep it from being squashed.
    width: 50,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  noPill: {
    width: 50,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
