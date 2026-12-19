import React, { createContext, useCallback, useContext, useRef, useState, useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useQueryClient } from '@tanstack/react-query';
import {
  clearCurrentSupabaseAuthStorage,
  clearLegacySupabaseAuthStorage,
  readStoredSession,
  supabase,
} from './supabase';
import { registerForPushNotificationsAsync, unregisterPushNotificationsAsync } from './notifications';

const SESSION_KEY = 'vsyk_member_id';

interface MemberProfile {
  id: string;
  customer_id?: string | null;
  customer_type?: string | null;
  full_name: string;
  phone: string;
  email?: string | null;
  age?: number | null;
  gender?: string | null;
  gstin_number?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  aadhar_number?: string | null;
  pan_number?: string | null;
  credit_score?: number | null;
  kyc_status?: string | null;
  notes?: string | null;
  created_at?: string | null;
}

/** Minimal shape of the Supabase session returned by the backend OTP verify. */
interface AuthSessionTokens {
  access_token: string;
  refresh_token: string;
}

interface MemberSessionContextType {
  memberId: string | null;
  memberProfile: MemberProfile | null;
  isLoading: boolean;
  /** The saved login could not be checked because there is no connection. */
  isOffline: boolean;
  /** The profile could not be loaded; memberProfile may be null. */
  profileFailed: boolean;
  /** Try restoring the saved login again. */
  retrySession: () => Promise<void>;
  /**
   * Establish an authenticated member session from the backend OTP-verify
   * response. Sets the real Supabase Auth session (so RLS/authorized queries
   * work) and records the resolved customer id.
   */
  loginWithSession: (session: AuthSessionTokens, customerId: string) => Promise<void>;
  setMember: (id: string) => Promise<void>;
  logout: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const MemberSessionContext = createContext<MemberSessionContextType>({
  memberId: null,
  memberProfile: null,
  isLoading: true,
  isOffline: false,
  profileFailed: false,
  retrySession: async () => { },
  loginWithSession: async () => { },
  setMember: async () => { },
  logout: async () => { },
  refreshProfile: async () => { },
});

export function MemberSessionProvider({ children }: { children: React.ReactNode }) {
  const [memberId, setMemberId] = useState<string | null>(null);
  const [memberProfile, setMemberProfile] = useState<MemberProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isOffline, setIsOffline] = useState(false);
  const [profileFailed, setProfileFailed] = useState(false);
  const queryClient = useQueryClient();
  const offlineRef = useRef(false);
  offlineRef.current = isOffline;

  const loadProfile = async (id: string) => {
    try {
      const { data, error } = await supabase
        .from('customers')
        .select('id, full_name, phone, email, age, gender, customer_type, address_line1, address_line2, city, state, postal_code, aadhar_number, pan_number, gstin_number, kyc_status, notes, created_at')
        .eq('id', id)
        .single();
      if (error) throw error;
      setMemberProfile(data);
      setProfileFailed(false);
    } catch (err) {
      console.warn('Failed to load member profile:', err);
      setProfileFailed(true);
    }
  };

  const restoreSession = useCallback(async () => {
    setIsLoading(true);
    try {
      await clearLegacySupabaseAuthStorage();

      // Prefer the real authenticated Supabase session. The member's
      // customer id is carried in the auth user's metadata (set by the
      // backend OTP verify).
      const stored = await readStoredSession();
      if (stored.status === 'offline') {
        // Keep the saved login. The screen offers a retry instead.
        setIsOffline(true);
        return;
      }
      setIsOffline(false);

      const customerId = stored.status === 'ok'
        ? (stored.session.user?.user_metadata as any)?.customer_id as string | undefined
        : undefined;
      if (customerId) {
        await AsyncStorage.setItem(SESSION_KEY, customerId);
        setMemberId(customerId);
        // Screens cope without the profile, so do not hold them up for it.
        void loadProfile(customerId);
        return;
      }

      // A customer id alone is not an authenticated session and cannot pass
      // the current RLS policies. Remove the old fallback instead of opening
      // member screens with a stale identity.
      if (stored.status === 'none') await clearCurrentSupabaseAuthStorage();
      await AsyncStorage.removeItem(SESSION_KEY);
      setMemberId(null);
      setMemberProfile(null);
    } catch (err) {
      console.warn('Could not restore the saved session:', err);
      setMemberId(null);
      setMemberProfile(null);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    void restoreSession();

    // Keep the app-level member identity synchronized with Supabase. This is
    // especially important when Auth automatically removes a revoked refresh
    // token and emits SIGNED_OUT.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      // Back online after starting offline (deferred: no Supabase calls in here).
      if (event === 'TOKEN_REFRESHED' && offlineRef.current) {
        setTimeout(() => { void restoreSession(); }, 0);
      }
      if (event === 'SIGNED_OUT' || (!session && event === 'INITIAL_SESSION')) {
        void AsyncStorage.removeItem(SESSION_KEY);
        if (mounted) {
          setMemberId(null);
          setMemberProfile(null);
        }
      }
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, [restoreSession]);

  useEffect(() => {
    if (!memberId) return;
    registerForPushNotificationsAsync(memberId).catch((err) => {
      console.warn('Push registration failed:', err);
    });
    const channel = supabase
      .channel('member-profile-updates')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customers', filter: `id=eq.${memberId}` }, () => {
        loadProfile(memberId);
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [memberId]);

  const loginWithSession = async (session: AuthSessionTokens, customerId: string) => {
    // Install the real Supabase Auth session; all subsequent queries run as
    // this authenticated member (required for RLS in the next phase).
    const { error } = await supabase.auth.setSession({
      access_token: session.access_token,
      refresh_token: session.refresh_token,
    });
    if (error) throw error;
    await AsyncStorage.setItem(SESSION_KEY, customerId);
    setIsOffline(false);
    setMemberId(customerId);
    await loadProfile(customerId);
  };

  const setMember = async (id: string) => {
    await AsyncStorage.setItem(SESSION_KEY, id);
    setMemberId(id);
    await loadProfile(id);
  };

  const logout = async () => {
    if (memberId) {
      await unregisterPushNotificationsAsync(memberId).catch((err) => {
        console.warn('Could not remove this device from alerts:', err);
      });
    }
    try {
      // Local sign-out is sufficient for the device and still succeeds when
      // the server-side refresh token/session has already been revoked.
      await supabase.auth.signOut({ scope: 'local' });
    } finally {
      await AsyncStorage.removeItem(SESSION_KEY);
      setMemberId(null);
      setMemberProfile(null);
      setProfileFailed(false);
      // Nothing from this customer may be visible to the next one.
      queryClient.clear();
    }
  };

  const refreshProfile = async () => {
    if (memberId) await loadProfile(memberId);
  };

  return (
    <MemberSessionContext.Provider value={{ memberId, memberProfile, isLoading, isOffline, profileFailed, retrySession: restoreSession, loginWithSession, setMember, logout, refreshProfile }}>
      {children}
    </MemberSessionContext.Provider>
  );
}

export function useMemberSession() {
  return useContext(MemberSessionContext);
}
