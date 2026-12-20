import '../global.css';
import { useEffect, useState } from 'react';
import { Stack, useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useFonts } from 'expo-font';
import { MemberSessionProvider } from '../lib/MemberSessionContext';
import {
  routeForNotificationData,
  subscribeToNotificationResponses,
  type NotificationResponse,
} from '../lib/notifications';
import {
  SpaceGrotesk_300Light,
  SpaceGrotesk_400Regular,
  SpaceGrotesk_500Medium,
  SpaceGrotesk_600SemiBold,
  SpaceGrotesk_700Bold,
} from '@expo-google-fonts/space-grotesk';
import {
  Inter_300Light,
  Inter_400Regular,
  Inter_500Medium,
  Inter_600SemiBold,
  Inter_700Bold,
} from '@expo-google-fonts/inter';
import {
  HindMadurai_400Regular,
  HindMadurai_500Medium,
  HindMadurai_600SemiBold,
  HindMadurai_700Bold,
} from '@expo-google-fonts/hind-madurai';
import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { View, ActivityIndicator, AppState, Platform } from 'react-native';
import { Colors } from '../lib/constants';
import { initializeAppLanguage } from '../lib/i18n';
import { isConnectionProblem } from '../lib/supabase';
import { installWebAlertAdapter } from '../lib/webAlertAdapter';

installWebAlertAdapter();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 1000 * 60 * 5, // 5 minutes
      // supabase-js already retries dropped connections for several seconds;
      // retrying on top of that leaves people watching a spinner.
      retry: (failures, error) => failures < 1 && !isConnectionProblem(error),
    },
  },
});

// Handles taps on push notifications (cold start + warm), routing the user to
// the relevant screen. Rendered inside the router tree so useRouter is valid.
function NotificationRouter() {
  const router = useRouter();

  useEffect(() => {
    let mounted = true;
    let unsubscribe = () => {};

    const go = (response: NotificationResponse | null) => {
      const data = response?.notification?.request?.content?.data;
      const path = routeForNotificationData(data);
      if (path && mounted) router.push(path as any);
    };

    void subscribeToNotificationResponses(go).then((removeListener) => {
      if (mounted) unsubscribe = removeListener;
      else removeListener();
    });

    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [router]);

  return null;
}

export default function RootLayout() {
  const [languageReady, setLanguageReady] = useState(false);
  const [fontsLoaded, fontError] = useFonts({
    SpaceGrotesk_300Light,
    SpaceGrotesk_400Regular,
    SpaceGrotesk_500Medium,
    SpaceGrotesk_600SemiBold,
    SpaceGrotesk_700Bold,
    Inter_300Light,
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    HindMadurai_400Regular,
    HindMadurai_500Medium,
    HindMadurai_600SemiBold,
    HindMadurai_700Bold,
  });

  useEffect(() => {
    let mounted = true;
    initializeAppLanguage()
      .catch((error) => console.warn('Could not restore language preference:', error))
      .finally(() => {
        if (mounted) setLanguageReady(true);
      });
    return () => { mounted = false; };
  }, []);

  // Balances can change while the app is in the background, so refresh stale
  // data when the customer comes back to it.
  useEffect(() => {
    if (Platform.OS === 'web') return;
    const subscription = AppState.addEventListener('change', (state) => {
      focusManager.setFocused(state === 'active');
    });
    return () => subscription.remove();
  }, []);

  // A font that fails to load must not leave the app on a blank screen.
  if ((!fontsLoaded && !fontError) || !languageReady) {
    return (
      <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: Colors.primary }}>
        <ActivityIndicator size="large" color={Colors.secondary} />
      </View>
    );
  }

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <MemberSessionProvider>
          <StatusBar style="dark" />
          <NotificationRouter />
          <Stack screenOptions={{ headerShown: false, headerBackButtonMenuEnabled: false }}>
            <Stack.Screen name="index" options={{ headerShown: false }} />
            <Stack.Screen name="(auth)" options={{ headerShown: false }} />
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            <Stack.Screen name="(admin)" options={{ headerShown: false }} />
            <Stack.Screen name="(staff)" options={{ headerShown: false }} />
          </Stack>
        </MemberSessionProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
