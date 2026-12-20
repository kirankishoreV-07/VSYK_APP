import { useState, useRef, useEffect } from 'react';
import {
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  StyleSheet,
  KeyboardAvoidingView,
  Keyboard,
  Platform,
  Alert,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { LocalizedText as Text } from '../../components/LocalizedText';
import { useRouter } from 'expo-router';
import * as Haptics from 'expo-haptics';
import * as WebBrowser from 'expo-web-browser';
import { Image } from 'expo-image';
import Svg, { Path } from 'react-native-svg';
import { Colors, Shadows, Spacing, Radii } from '../../lib/constants';
import { supabase } from '../../lib/supabase';
import { ApiError, apiPost } from '../../lib/api';
import { isIndianMobile, toLocalMobile } from '../../lib/phone';
import { openSupport, PRIVACY_POLICY_URL } from '../../lib/support';
import { useMemberSession } from '../../lib/MemberSessionContext';
import { useTranslation } from 'react-i18next';
import { setAppLanguage } from '../../lib/i18n';

interface OtpVerifyResponse {
  ok: boolean;
  customerId: string;
  session: { access_token: string; refresh_token: string };
}

interface AdminLoginResponse {
  ok: boolean;
  session: { access_token: string; refresh_token: string };
}

export default function LoginScreen() {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { loginWithSession } = useMemberSession();
  const [role, setRole] = useState<'member' | 'staff' | 'admin'>('member');
  const [phone, setPhone] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showAdminPassword, setShowAdminPassword] = useState(false);
  const [staffPhone, setStaffPhone] = useState('');
  const [staffPassword, setStaffPassword] = useState('');
  const staffPasswordRef = useRef<TextInput>(null);
  const [loading, setLoading] = useState(false);
  // Member OTP flow
  const [memberStep, setMemberStep] = useState<'phone' | 'otp'>('phone');
  const [otp, setOtp] = useState('');
  const [resendIn, setResendIn] = useState(0);
  const adminEmailRef = useRef<TextInput>(null);
  const adminPasswordRef = useRef<TextInput>(null);

  // Countdown for the OTP resend cooldown.
  useEffect(() => {
    if (resendIn <= 0) return;
    const t = setTimeout(() => setResendIn((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendIn]);


  // Step 1 — request an OTP delivered over WhatsApp. The backend is the sole
  // authority on eligibility; we intentionally show a generic message so the
  // screen never reveals whether a number is registered.
  const handleRequestOtp = async () => {
    const cleanPhone = toLocalMobile(phone);
    if (!isIndianMobile(cleanPhone)) {
      Alert.alert(t('login.invalidNumber'), t('login.invalidNumberMessage'));
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLoading(true);
    try {
      await apiPost('/api/auth/otp/request', { phone: cleanPhone });
      setOtp('');
      setMemberStep('otp');
      setResendIn(60);
    } catch (err: any) {
      // "Please wait" means a code went out less than a minute ago and still
      // works, so let the customer enter it instead of leaving them stuck.
      if (err instanceof ApiError && err.status === 429 && memberStep === 'phone') {
        setOtp('');
        setMemberStep('otp');
        setResendIn(60);
      }
      Alert.alert(t('login.otpSendFailed'), err?.message || t('common.tryAgain'));
    } finally {
      setLoading(false);
    }
  };

  // Step 2 — verify the OTP and install the real authenticated session.
  const handleVerifyOtp = async () => {
    const cleanPhone = toLocalMobile(phone);
    if (!/^\d{6}$/.test(otp)) {
      Alert.alert(t('login.invalidOtp'), t('login.invalidOtpMessage'));
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLoading(true);
    try {
      const res = await apiPost<OtpVerifyResponse>('/api/auth/otp/verify', {
        phone: cleanPhone,
        otp,
      });
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await loginWithSession(res.session, res.customerId);
      router.replace('/(tabs)');
    } catch (err: any) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      Alert.alert(t('login.verificationFailed'), err?.message || t('login.invalidOrExpiredOtp'));
      setLoading(false);
    }
  };

  const resetMemberFlow = () => {
    setMemberStep('phone');
    setOtp('');
    setResendIn(0);
  };

  // Staff sign in with the password the admin gave them. Their session opens
  // only the staff screen; the server refuses it everywhere else.
  const handleStaffLogin = async () => {
    if (loading) return;
    if (!isIndianMobile(staffPhone) || !staffPassword) {
      Alert.alert(t('staff.login_loginFailed'), t('staff.login_staffMissing'));
      return;
    }
    Keyboard.dismiss();
    setLoading(true);
    try {
      const result = await apiPost<AdminLoginResponse>('/api/auth/staff/login', { phone: staffPhone, password: staffPassword });
      const { error } = await supabase.auth.setSession(result.session);
      if (error) throw error;
      setStaffPassword('');
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace('/(staff)/staff' as any);
    } catch (err: any) {
      Alert.alert(t('staff.login_loginFailed'), err?.message || t('errors.serverProblem'));
    } finally {
      setLoading(false);
    }
  };

  // Real Supabase Auth sign-in, then confirm the resulting session actually
  // belongs to an admin (row in admin_users, checked via RLS: a non-admin
  // authenticated user simply gets zero rows back, never an error) before
  // allowing entry to the admin app. Signing in without this check would let
  // any valid Supabase Auth user (e.g. a member account) into /(admin)/* —
  // the route guard in the admin layout re-checks this on every load too.
  const handleAdminLogin = async () => {
    const identifier = username.normalize('NFKC').replace(/\s+/g, '');
    if (!identifier || !password) {
      Alert.alert('Error', 'Please enter both username/email and password.');
      return;
    }
    setUsername(identifier);

    Keyboard.dismiss();
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setLoading(true);

    try {
      const authData = await apiPost<AdminLoginResponse>('/api/auth/admin/login', {
        identifier,
        password,
      });
      const { error: sessionError } = await supabase.auth.setSession(authData.session);
      if (sessionError) throw sessionError;

      const { data: adminRow, error: adminError } = await supabase
        .from('admin_users')
        .select('id')
        .eq('id', (await supabase.auth.getUser()).data.user?.id)
        .maybeSingle();

      if (adminError || !adminRow) {
        await supabase.auth.signOut({ scope: 'local' });
        Alert.alert('Not an Admin Account', 'This account does not have admin access.');
        return;
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.replace('/(admin)/dashboard');
    } catch (err: any) {
      Alert.alert('Login Failed', err?.message || 'An unexpected error occurred.');
    } finally {
      setLoading(false);
    }
  };



  return (
    <SafeAreaView style={styles.safeArea}>
      {/* Top App Bar */}
      <View style={styles.appBar}>
        <View style={styles.appBarLeft}>
          <Text style={styles.appBarTitle}>VSYK CHITS</Text>
        </View>
        <TouchableOpacity
          style={styles.translateBtn}
          onPress={() => { void setAppLanguage(i18n.resolvedLanguage === 'ta' ? 'en' : 'ta'); }}
          accessibilityRole="button"
          accessibilityLabel={t('login.changeLanguage')}
        >
          <Svg width={24} height={24} viewBox="0 0 24 24" fill="#94a3b8">
            <Path d="m12.87 15.07-2.54-2.51.03-.03c1.74-1.94 2.98-4.17 3.71-6.53H17V4h-7V2H8v2H1v1.99h11.17C11.5 7.92 10.44 9.75 9 11.35 8.07 10.32 7.3 9.19 6.69 8h-2c.73 1.63 1.73 3.17 2.98 4.56l-5.09 5.02L4 19l5-5 3.11 3.11.76-2.04zM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12zm-2.62 7 1.62-4.33L19.12 17h-3.24z" />
          </Svg>
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1 }}
      >
        <ScrollView
          contentContainerStyle={styles.scrollContent}
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        >
          {/* Hero Branding */}
          <View style={styles.heroSection}>
            <View style={styles.logoContainer}>
              <Image
                source={require('../../assets/logo.png')}
                style={styles.logoImage}
                contentFit="contain"
                contentPosition="center"
                transition={200}
              />
            </View>
            <Text style={styles.welcomeTitle}>{role !== 'admin' ? t('login.welcomeBack') : 'Welcome Back'}</Text>
            <Text style={styles.welcomeSubtitle}>
              {role === 'member' ? t('login.welcomeSubtitle') : role === 'staff' ? t('staff.login_staffSubtitle') : 'Access the administration portal securely.'}
            </Text>
          </View>

          {/* Role Selector */}
          <View style={styles.roleSelector}>
            <TouchableOpacity
              style={[
                styles.roleBtn,
                role === 'member' && styles.roleBtnActive,
              ]}
              onPress={() => {
                setRole('member');
                Haptics.selectionAsync();
              }}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.roleBtnText,
                  role === 'member' && styles.roleBtnTextActive,
                ]}
              >
                {t('login.member')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.roleBtn, role === 'staff' && styles.roleBtnActive]}
              onPress={() => { setRole('staff'); Haptics.selectionAsync(); }}
              activeOpacity={0.8}
            >
              <Text style={[styles.roleBtnText, role === 'staff' && styles.roleBtnTextActive]}>
                {t('staff.login_staff')}
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[
                styles.roleBtn,
                role === 'admin' && styles.roleBtnActive,
              ]}
              onPress={() => {
                setRole('admin');
                Haptics.selectionAsync();
                requestAnimationFrame(() => adminEmailRef.current?.focus());
              }}
              activeOpacity={0.8}
            >
              <Text
                style={[
                  styles.roleBtnText,
                  role === 'admin' && styles.roleBtnTextActive,
                ]}
              >
                Admin
              </Text>
            </TouchableOpacity>
          </View>

          {/* Login Form Card */}
          <View style={styles.formCard}>
            {role === 'member' ? (
              memberStep === 'phone' ? (
                <>
                  {/* Phone Input */}
                  <View style={styles.inputGroup}>
                    <Text style={styles.inputLabel}>{t('login.registeredPhone')}</Text>
                    <View style={styles.phoneInputRow}>
                      <Text style={styles.phonePrefix}>+91</Text>
                      <TextInput
                        style={styles.phoneInput}
                        placeholder={t('login.phonePlaceholder')}
                        placeholderTextColor="#CBD5E1"
                        keyboardType="phone-pad"
                        autoComplete="tel"
                        textContentType="telephoneNumber"
                        value={phone}
                        onChangeText={(value) => setPhone(toLocalMobile(value))}
                        editable={!loading}
                      />
                    </View>
                  </View>

                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#94A3B8', marginBottom: 8, textAlign: 'center' }}>
                    {t('login.otpWhatsAppHelp')}
                  </Text>

                  {/* Send OTP Button */}
                  <TouchableOpacity
                    style={styles.submitBtn}
                    onPress={handleRequestOtp}
                    activeOpacity={0.9}
                    disabled={loading}
                  >
                    <Text style={styles.submitBtnText}>
                      {loading ? t('login.sending') : t('login.sendOtp')}
                    </Text>
                    {!loading && (
                      <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.onBackground}>
                        <Path d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8-8-8z" />
                      </Svg>
                    )}
                  </TouchableOpacity>
                </>
              ) : (
                <>
                  {/* OTP Input */}
                  <View style={styles.inputGroup}>
                    <View style={styles.otpHeaderRow}>
                      <Text style={styles.inputLabel}>{t('login.enterOtp')}</Text>
                      <TouchableOpacity onPress={resetMemberFlow} disabled={loading}>
                        <Text style={styles.resendOtp}>{t('login.changeNumber')}</Text>
                      </TouchableOpacity>
                    </View>
                    <TextInput
                      style={[styles.textInput, { textAlign: 'center', letterSpacing: 8, fontSize: 22 }]}
                      placeholder="______"
                      placeholderTextColor="#CBD5E1"
                      keyboardType="number-pad"
                      maxLength={6}
                      value={otp}
                      onChangeText={(t) => setOtp(t.replace(/\D/g, ''))}
                      editable={!loading}
                      autoFocus
                      autoComplete="sms-otp"
                      textContentType="oneTimeCode"
                      accessibilityLabel={t('login.enterOtp')}
                    />
                  </View>

                  <Text style={{ fontFamily: 'Inter_400Regular', fontSize: 13, color: '#94A3B8', marginBottom: 8, textAlign: 'center' }}>
                    {t('login.sentToWhatsApp', { phone })}
                  </Text>

                  {/* Verify Button */}
                  <TouchableOpacity
                    style={styles.submitBtn}
                    onPress={handleVerifyOtp}
                    activeOpacity={0.9}
                    disabled={loading}
                  >
                    <Text style={styles.submitBtnText}>
                      {loading ? t('login.verifying') : t('login.verifyLogin')}
                    </Text>
                    {!loading && (
                      <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.onBackground}>
                        <Path d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8-8-8z" />
                      </Svg>
                    )}
                  </TouchableOpacity>

                  {/* Resend */}
                  <TouchableOpacity
                    onPress={handleRequestOtp}
                    disabled={loading || resendIn > 0}
                    style={{ alignItems: 'center', paddingVertical: 8 }}
                  >
                    <Text style={[styles.resendOtp, (loading || resendIn > 0) && { color: '#CBD5E1' }]}>
                      {resendIn > 0 ? t('login.resendIn', { seconds: resendIn }) : t('login.resendOtp')}
                    </Text>
                  </TouchableOpacity>
                </>
              )
            ) : role === 'staff' ? (
              <>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>{t('staff.login_staffPhone')}</Text>
                  <View style={styles.phoneInputRow}>
                    <Text style={styles.phonePrefix}>+91</Text>
                    <TextInput
                      style={styles.phoneInput}
                      placeholder={t('login.phonePlaceholder')}
                      placeholderTextColor="#CBD5E1"
                      keyboardType="phone-pad"
                      autoComplete="tel"
                      textContentType="telephoneNumber"
                      accessibilityLabel={t('staff.login_staffPhone')}
                      value={staffPhone}
                      onChangeText={(value) => setStaffPhone(toLocalMobile(value))}
                      onSubmitEditing={() => staffPasswordRef.current?.focus()}
                      editable={!loading}
                    />
                  </View>
                </View>
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>{t('staff.login_staffPassword')}</Text>
                  <TextInput
                    ref={staffPasswordRef}
                    style={styles.textInput}
                    placeholder={t('staff.login_staffPasswordPlaceholder')}
                    placeholderTextColor="#CBD5E1"
                    value={staffPassword}
                    onChangeText={setStaffPassword}
                    secureTextEntry
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="current-password"
                    textContentType="password"
                    returnKeyType="done"
                    onSubmitEditing={handleStaffLogin}
                    editable={!loading}
                  />
                  <Text style={styles.inputHint}>{t('staff.login_staffHelp')}</Text>
                </View>
                <TouchableOpacity
                  style={styles.submitBtn}
                  onPress={handleStaffLogin}
                  activeOpacity={0.9}
                  disabled={loading}
                  accessibilityRole="button"
                >
                  <Text style={styles.submitBtnText}>
                    {loading ? t('staff.login_loggingIn') : t('staff.login_staffLogin')}
                  </Text>
                </TouchableOpacity>
              </>
            ) : (
              <>
                {/* Admin Email Input */}
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>USERNAME OR EMAIL</Text>
                  <TextInput
                    ref={adminEmailRef}
                    style={styles.textInput}
                    placeholder="Enter admin username or email"
                    placeholderTextColor="#CBD5E1"
                    value={username}
                    onChangeText={(value) => setUsername(value.replace(/\s/g, ''))}
                    autoCapitalize="none"
                    autoCorrect={false}
                    autoComplete="username"
                    textContentType="username"
                    keyboardType="default"
                    returnKeyType="next"
                    editable={!loading}
                    onSubmitEditing={() => adminPasswordRef.current?.focus()}
                    blurOnSubmit={false}
                  />
                  <Text style={styles.inputHint}>
                    Use your registered admin username or email.
                  </Text>
                </View>

                {/* Admin Password Input */}
                <View style={styles.inputGroup}>
                  <Text style={styles.inputLabel}>PASSWORD</Text>
                  <View style={styles.passwordInputContainer}>
                    <TextInput
                      ref={adminPasswordRef}
                      style={styles.passwordInput}
                      placeholder="Enter admin password"
                      placeholderTextColor="#CBD5E1"
                      value={password}
                      onChangeText={setPassword}
                      secureTextEntry={!showAdminPassword}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoComplete="current-password"
                      textContentType="password"
                      returnKeyType="done"
                      editable={!loading}
                      onSubmitEditing={handleAdminLogin}
                    />
                    <TouchableOpacity
                      style={styles.passwordVisibilityButton}
                      onPress={() => setShowAdminPassword((visible) => !visible)}
                      disabled={loading}
                      accessibilityRole="button"
                      accessibilityLabel={showAdminPassword ? 'Hide admin password' : 'Show admin password'}
                      accessibilityState={{ checked: showAdminPassword, disabled: loading }}
                    >
                      <Svg width={22} height={22} viewBox="0 0 24 24" fill="#64748B">
                        <Path d={showAdminPassword
                          ? 'M12 6a9.77 9.77 0 0 1 8.82 6A9.77 9.77 0 0 1 12 18a9.77 9.77 0 0 1-8.82-6A9.77 9.77 0 0 1 12 6Zm0 2c-2.73 0-5.13 1.48-6.54 4 1.41 2.52 3.81 4 6.54 4s5.13-1.48 6.54-4C17.13 9.48 14.73 8 12 8Zm0 1.5A2.5 2.5 0 1 1 12 14.5 2.5 2.5 0 0 1 12 9.5Z'
                          : 'M2.1 3.51 3.51 2.1l18.39 18.39-1.41 1.41-3.02-3.02A10.63 10.63 0 0 1 12 20C7 20 2.73 16.89 1 12c.68-1.91 1.75-3.57 3.11-4.88L2.1 5.11v-1.6ZM5.53 8.54A8.2 8.2 0 0 0 3.17 12C4.74 15.67 7.97 18 12 18c1.4 0 2.69-.28 3.84-.78l-1.55-1.55A4 4 0 0 1 8.33 9.7l-2.8-1.16ZM12 4c5 0 9.27 3.11 11 8a11.8 11.8 0 0 1-2.31 3.92l-1.42-1.42A9.6 9.6 0 0 0 20.83 12C19.26 8.33 16.03 6 12 6c-.86 0-1.68.11-2.45.32L7.9 4.67A11.6 11.6 0 0 1 12 4Zm-.8 4.08L15.92 12.8A4 4 0 0 0 11.2 8.08Z'} />
                      </Svg>
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Submit Button */}
                <TouchableOpacity
                  style={styles.submitBtn}
                  onPress={handleAdminLogin}
                  activeOpacity={0.9}
                  disabled={loading}
                >
                  <Text style={styles.submitBtnText}>
                    {loading ? 'Authenticating...' : 'Login to Admin Portal'}
                  </Text>
                  {!loading && (
                    <Svg width={24} height={24} viewBox="0 0 24 24" fill={Colors.onBackground}>
                      <Path d="M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8-8-8z" />
                    </Svg>
                  )}
                </TouchableOpacity>
              </>
            )}
          </View>

          {/* Support + privacy */}
          <View style={styles.supportRow}>
            <Text style={styles.supportText}>
              {role !== 'admin' ? t('login.needHelp') : 'Need help logging in?'}
            </Text>
            <TouchableOpacity
              style={styles.linkBtn}
              accessibilityRole="link"
              onPress={() => { openSupport().catch(() => Alert.alert(t('login.contactSupport'), t('errors.supportUnavailable'))); }}
            >
              <Text style={styles.supportLink}>{role !== 'admin' ? t('login.contactSupport') : 'Contact Support'}</Text>
            </TouchableOpacity>
          </View>
          <TouchableOpacity
            style={[styles.linkBtn, { alignSelf: 'center' }]}
            accessibilityRole="link"
            onPress={() => { WebBrowser.openBrowserAsync(PRIVACY_POLICY_URL).catch(() => Alert.alert(t('privacy.title'), t('errors.noConnection'))); }}
          >
            <Text style={styles.supportLink}>{role !== 'admin' ? t('profile.privacyPolicy') : 'Privacy Policy'}</Text>
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  appBar: {
    height: 64,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 20,
    backgroundColor: 'rgba(255,255,255,0.8)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(241,245,249,0.5)',
    ...Shadows.premium,
  },
  appBarLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  appBarTitle: {
    fontFamily: 'SpaceGrotesk_700Bold',
    fontSize: 20,
    color: Colors.primary,
    letterSpacing: -1,
  },
  translateBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingHorizontal: Spacing.containerPadding,
    paddingTop: Spacing.xxl,
    paddingBottom: Spacing.xl,
  },
  heroSection: {
    alignItems: 'center',
    marginTop: Spacing.lg,
    marginBottom: Spacing.xxl,
  },
  logoContainer: {
    width: 148,
    height: 148,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: Spacing.md,
    padding: 12,
  },
  logoImage: {
    width: '100%',
    height: '100%',
  },
  welcomeTitle: {
    fontFamily: 'SpaceGrotesk_600SemiBold',
    fontSize: 32,
    lineHeight: 40,
    color: Colors.primary,
    letterSpacing: -0.32,
    marginBottom: 4,
  },
  welcomeSubtitle: {
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    lineHeight: 24,
    color: Colors.onSurfaceVariant,
    textAlign: 'center',
    maxWidth: 280,
  },
  roleSelector: {
    flexDirection: 'row',
    padding: 4,
    backgroundColor: '#F1F5F9',
    borderRadius: Radii.xl,
    marginBottom: Spacing.xl,
  },
  roleBtn: {
    // Share the row by text length: Tamil labels are much longer.
    flexGrow: 1,
    flexShrink: 1,
    minHeight: 44,
    paddingVertical: Spacing.sm,
    paddingHorizontal: 4,
    borderRadius: Radii.lg,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roleBtnActive: {
    backgroundColor: '#FFFFFF',
    ...Shadows.subtle,
  },
  roleBtnText: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 12,
    letterSpacing: 0.3,
    textAlign: 'center',
    color: '#94A3B8',
    textTransform: 'uppercase',
  },
  roleBtnTextActive: {
    color: Colors.primary,
  },
  formCard: {
    backgroundColor: '#FFFFFF',
    padding: Spacing.lg,
    borderRadius: Radii['2xl'],
    borderWidth: 1,
    borderColor: '#F8FAFC',
    marginBottom: Spacing.lg,
    ...Shadows.blueTint,
    gap: Spacing.lg,
  },
  inputGroup: {
    gap: Spacing.sm,
  },
  inputLabel: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.6,
    color: '#94A3B8',
    textTransform: 'uppercase',
    marginLeft: 4,
  },
  inputHint: {
    fontFamily: 'Inter_400Regular',
    fontSize: 12,
    lineHeight: 17,
    color: '#64748B',
    marginHorizontal: 4,
  },
  phoneInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: Radii.xl,
    backgroundColor: '#FFFFFF',
  },
  phonePrefix: {
    fontFamily: 'Inter_500Medium',
    fontSize: 16,
    color: '#94A3B8',
    paddingLeft: 16,
    paddingRight: 4,
  },
  phoneInput: {
    flex: 1,
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    color: Colors.onSurface,
    paddingVertical: 16,
    paddingRight: 16,
  },
  textInput: {
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    color: Colors.onSurface,
    paddingVertical: 16,
    paddingHorizontal: 16,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: Radii.xl,
    backgroundColor: '#FFFFFF',
  },
  passwordInputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: Radii.xl,
    backgroundColor: '#FFFFFF',
  },
  passwordInput: {
    flex: 1,
    fontFamily: 'Inter_400Regular',
    fontSize: 16,
    color: Colors.onSurface,
    paddingVertical: 16,
    paddingLeft: 16,
    paddingRight: 8,
  },
  passwordVisibilityButton: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 4,
  },
  otpHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    marginLeft: 4,
  },
  resendOtp: {
    fontFamily: 'Inter_700Bold',
    fontSize: 12,
    color: Colors.secondary,
    letterSpacing: 0.6,
  },
  otpRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  otpBox: {
    width: 48,
    height: 56,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: Radii.lg,
    backgroundColor: '#FFFFFF',
    textAlign: 'center',
    fontFamily: 'SpaceGrotesk_600SemiBold',
    fontSize: 24,
    lineHeight: 32,
    color: Colors.onSurface,
  },
  otpBoxFilled: {
    borderColor: Colors.secondary,
    borderWidth: 2,
  },
  submitBtn: {
    backgroundColor: Colors.secondary,
    paddingVertical: Spacing.md,
    borderRadius: Radii.xl,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.md,
    ...Shadows.premium,
  },
  submitBtnText: {
    fontFamily: 'SpaceGrotesk_600SemiBold',
    fontSize: 18,
    color: Colors.onBackground,
  },
  supportRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: Spacing.md,
  },
  linkBtn: { minHeight: 48, paddingHorizontal: 8, justifyContent: 'center' },
  supportText: {
    fontFamily: 'Inter_600SemiBold',
    fontSize: 14,
    color: Colors.onSurfaceVariant,
  },
  supportLink: {
    fontSize: 14,
    color: Colors.primary,
    fontFamily: 'Inter_700Bold',
  },
});
