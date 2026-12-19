import 'react-native-url-polyfill/auto';
import { AppState, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { createClient } from '@supabase/supabase-js';
import type { SupportedStorage } from '@supabase/supabase-js';
import Constants, { ExecutionEnvironment } from 'expo-constants';

const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL!;
const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY!;

// Keep the auth storage namespace under our control. The app previously used
// Supabase's generated default key; sessions created before the OTP/admin-auth
// rework can contain refresh tokens that no longer exist server-side. Reading
// one of those tokens during client initialization causes AuthApiError:
// "Invalid Refresh Token: Refresh Token Not Found". Versioning the key makes
// that one-time auth migration explicit and prevents the stale token from
// being restored. Users with an old session will simply log in again.
const AUTH_STORAGE_KEY = Constants.executionEnvironment === ExecutionEnvironment.StoreClient
  ? 'vsyk-auth-session-v2-expo-go'
  : 'vsyk-auth-session-v2';

// Expo Router renders web routes on the server as well as in the browser.
// React Native AsyncStorage's web adapter reads `window.localStorage`, which
// throws during SSR because `window` does not exist. Use a guarded web adapter
// so direct links/refreshes render safely while native platforms keep using
// AsyncStorage exactly as before.
const webAuthStorage: SupportedStorage = {
  getItem: async (key) => (
    typeof window === 'undefined' ? null : window.localStorage.getItem(key)
  ),
  setItem: async (key, value) => {
    if (typeof window !== 'undefined') window.localStorage.setItem(key, value);
  },
  removeItem: async (key) => {
    if (typeof window !== 'undefined') window.localStorage.removeItem(key);
  },
};

const authStorage: SupportedStorage = typeof window === 'undefined'
  ? webAuthStorage
  : (typeof document !== 'undefined' ? webAuthStorage : AsyncStorage);

/** Remove the pre-v2 Supabase storage entries after the auth-key migration. */
export async function clearLegacySupabaseAuthStorage(): Promise<void> {
  try {
    const projectRef = new URL(supabaseUrl).hostname.split('.')[0];
    if (!projectRef) return;
    const legacyKey = `sb-${projectRef}-auth-token`;
    await AsyncStorage.multiRemove([
      legacyKey,
      `${legacyKey}-code-verifier`,
      `${legacyKey}-user`,
    ]);
  } catch {
    // A malformed/missing URL is handled by the Supabase client itself. Auth
    // cleanup should never prevent the app from rendering.
  }
}

/** Explicitly remove a revoked/corrupt current session and its PKCE state. */
export async function clearCurrentSupabaseAuthStorage(): Promise<void> {
  await Promise.all([
    authStorage.removeItem(AUTH_STORAGE_KEY),
    authStorage.removeItem(`${AUTH_STORAGE_KEY}-code-verifier`),
  ]);
}

export const supabase = createClient(supabaseUrl, supabaseAnonKey, {
  auth: {
    storage: authStorage,
    storageKey: AUTH_STORAGE_KEY,
    autoRefreshToken: true,
    persistSession: true,
    detectSessionInUrl: false,
  },
  realtime: {
    // On mobile the websocket commonly drops with a transient close (code 1001
    // "Stream end encountered") when the app is backgrounded or the network
    // flaps. Reconnect quickly with a capped backoff so subscriptions recover
    // on their own instead of staying dead until a manual refresh.
    reconnectAfterMs: (tries: number) => Math.min(tries * 1000, 10000),
    timeout: 20000,
  },
});

// Phones suspend timers in the background, so the automatic token refresh has
// to be paused and resumed with the app or a session can go stale unnoticed.
if (Platform.OS !== 'web') {
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}

/**
 * True when reading the session failed because the network did, not because
 * the session is bad. Signing someone out for being offline is never right.
 */
export function isConnectionProblem(error: unknown): boolean {
  const e = error as { name?: string; message?: string; status?: number } | null;
  return e?.name === 'AuthRetryableFetchError'
    || /network request failed|failed to fetch|fetch failed|timed? ?out|connection/i.test(e?.message || '');
}

const SESSION_WAIT_MS = 10_000;

export type StoredSession =
  | { status: 'ok'; session: NonNullable<Awaited<ReturnType<typeof supabase.auth.getSession>>['data']['session']> }
  | { status: 'none' }
  | { status: 'offline' };

/**
 * Read the saved session without hanging. Supabase keeps retrying an expired
 * token for about 30 seconds when offline; give up sooner and say so.
 */
export async function readStoredSession(): Promise<StoredSession> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      supabase.auth.getSession(),
      new Promise<'timeout'>((resolve) => { timer = setTimeout(() => resolve('timeout'), SESSION_WAIT_MS); }),
    ]);
    if (result === 'timeout') return { status: 'offline' };
    if (result.error) return isConnectionProblem(result.error) ? { status: 'offline' } : { status: 'none' };
    return result.data.session ? { status: 'ok', session: result.data.session } : { status: 'none' };
  } catch (error) {
    return isConnectionProblem(error) ? { status: 'offline' } : { status: 'none' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
