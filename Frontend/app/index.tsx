import { useCallback, useEffect, useRef, useState } from 'react';
import { View, Animated, Easing, StyleSheet, TouchableOpacity } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { useTranslation } from 'react-i18next';
import { LocalizedText as Text } from '../components/LocalizedText';
import { LinearGradient } from 'expo-linear-gradient';
import { useRouter } from 'expo-router';
import { Image } from 'expo-image';
import { Colors, Shadows } from '../lib/constants';
import { readStoredSession, supabase } from '../lib/supabase';

export default function SplashScreen() {
  const router = useRouter();
  const { t } = useTranslation();
  const [offline, setOffline] = useState(false);
  const active = useRef(true);
  const spinAnim = useRef(new Animated.Value(0)).current;
  const fadeAnim = useRef(new Animated.Value(0)).current;
  const scaleAnim = useRef(new Animated.Value(0.8)).current;

  useEffect(() => {
    // Spinner animation
    Animated.loop(
      Animated.timing(spinAnim, {
        toValue: 1,
        duration: 1200,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    ).start();

    // Fade in + scale up the logo
    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 800,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.spring(scaleAnim, {
        toValue: 1,
        friction: 8,
        tension: 40,
        useNativeDriver: true,
      }),
    ]).start();

  }, []);

  // Restore authenticated users to the correct role-specific home instead
  // of sending every cold start back through onboarding.
  const enterApp = useCallback(async () => {
    setOffline(false);
    const stored = await readStoredSession();
    if (!active.current) return;
    if (stored.status === 'offline') {
      setOffline(true);
      return;
    }
    if (stored.status === 'none') {
      router.replace('/(auth)/onboarding');
      return;
    }

    if ((stored.session.user.user_metadata as any)?.customer_id) {
      router.replace('/(tabs)');
      return;
    }

    // Only a hint for where to go: the server checks staff on every request.
    if ((stored.session.user.user_metadata as any)?.role === 'staff') {
      router.replace('/(staff)/staff' as any);
      return;
    }

    const { data: admin, error } = await supabase
      .from('admin_users')
      .select('id')
      .eq('id', stored.session.user.id)
      .maybeSingle();
    if (!active.current) return;
    if (error) setOffline(true);
    else router.replace(admin ? '/(admin)/dashboard' : '/(auth)/login');
  }, [router]);

  useEffect(() => {
    active.current = true;
    const timer = setTimeout(() => { void enterApp(); }, 1500);
    return () => {
      active.current = false;
      clearTimeout(timer);
    };
  }, [enterApp]);

  // Supabase keeps trying in the background; carry on as soon as it gets through.
  useEffect(() => {
    if (!offline) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'TOKEN_REFRESHED') setTimeout(() => { void enterApp(); }, 0);
    });
    return () => subscription.unsubscribe();
  }, [offline, enterApp]);

  const spinInterpolation = spinAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['0deg', '360deg'],
  });

  return (
    <LinearGradient
      colors={['#008B9C', '#00D1C1']} // Brighter teal contrast matching screenshot
      start={{ x: 0.1, y: 0.1 }}
      end={{ x: 0.9, y: 0.9 }}
      style={styles.container}
    >
      <StatusBar style="light" />
      {/* Abstract light beams to match the screenshot background */}
      <View style={[styles.beam, { top: '-10%', left: '-20%', transform: [{ rotate: '45deg' }] }]} />
      <View style={[styles.beam, { bottom: '-20%', right: '-10%', transform: [{ rotate: '45deg' }], width: 300 }]} />
      <View style={[styles.beam, { top: '30%', right: '-30%', transform: [{ rotate: '-45deg' }], width: 400 }]} />

      {/* Logo + Content */}
      <Animated.View
        style={[
          styles.contentContainer,
          { opacity: fadeAnim, transform: [{ scale: scaleAnim }] },
        ]}
      >
        {/* Render the user's provided logo */}
        <View style={styles.logoContainer}>
          <Image
            source={require('../assets/logo.png')}
            style={styles.logoImage}
            contentFit="contain"
            contentPosition="center"
            transition={500}
          />
        </View>

        {/* Brand Text */}
        <Text style={styles.headline}>VSYK CHITS</Text>
        <Text style={styles.subheadline}>Your Trusted Financial Partner</Text>
      </Animated.View>

      {/* Bottom Section */}
      <View style={styles.bottomSection}>
        {offline ? (
          <View style={styles.offline}>
            <Text style={styles.offlineText}>{t('errors.noConnection')}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => { void enterApp(); }} accessibilityRole="button">
              <Text style={styles.retryText}>{t('common.retry')}</Text>
            </TouchableOpacity>
          </View>
        ) : (
          /* Spinner matching screenshot's simple ring */
          <Animated.View
            style={[
              styles.spinner,
              { transform: [{ rotate: spinInterpolation }] },
            ]}
          />
        )}
      </View>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    overflow: 'hidden',
  },
  beam: {
    position: 'absolute',
    width: 200,
    height: '150%',
    backgroundColor: 'rgba(255,255,255,0.06)',
  },
  contentContainer: {
    alignItems: 'center',
    zIndex: 10,
    marginTop: -40,
  },
  logoContainer: {
    width: 180,
    height: 180,
    marginBottom: 32,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
  },
  logoImage: {
    width: '100%',
    height: '100%',
  },
  headline: {
    fontFamily: 'SpaceGrotesk_700Bold',
    fontSize: 40,
    color: '#FFFFFF',
    letterSpacing: -0.5,
    marginBottom: 8,
  },
  subheadline: {
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    color: 'rgba(255,255,255,0.9)',
    letterSpacing: 0.5,
  },
  bottomSection: {
    position: 'absolute',
    bottom: 60,
    left: 0,
    right: 0,
    alignItems: 'center',
    gap: 24,
  },
  spinner: {
    width: 28,
    height: 28,
    borderWidth: 2,
    borderColor: 'rgba(255,255,255,0.3)',
    borderTopColor: '#FFFFFF',
    borderRadius: 14,
  },
  offline: { alignItems: 'center', gap: 14, paddingHorizontal: 32 },
  offlineText: { fontFamily: 'Inter_500Medium', fontSize: 15, lineHeight: 22, color: '#FFFFFF', textAlign: 'center' },
  retryBtn: {
    minHeight: 48, minWidth: 160, borderRadius: 14, backgroundColor: '#FFFFFF',
    alignItems: 'center', justifyContent: 'center',
  },
  retryText: { fontFamily: 'Inter_700Bold', fontSize: 15, color: '#005E7D' },
});
