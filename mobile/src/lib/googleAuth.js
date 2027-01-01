import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { Platform } from 'react-native';
import { GoogleSignin, statusCodes } from '@react-native-google-signin/google-signin';
import { getSupabase } from './supabase';
import { getCloudConfig } from './cloudConfig';

// Complete any pending in-app browser auth flow on app launch (web + native).
WebBrowser.maybeCompleteAuthSession();

/**
 * Native Google sign-in (@react-native-google-signin/google-signin v17).
 *
 * Works in dev/prod builds on Android & iOS when a Google Web OAuth client ID
 * is configured (EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID) and enabled in Supabase.
 * Falls back to browser OAuth in Expo Go / web or when native is unavailable.
 */
let configuredClientId = '';

export function googleNativeAvailable() {
  const { googleWebClientId } = getCloudConfig();
  return (
    Platform.OS !== 'web' &&
    Boolean(googleWebClientId) &&
    typeof GoogleSignin?.signIn === 'function'
  );
}

function configureNative() {
  const { googleWebClientId } = getCloudConfig();
  if (!googleNativeAvailable() || configuredClientId === googleWebClientId) return;
  configuredClientId = googleWebClientId;
  GoogleSignin.configure({
    webClientId: googleWebClientId,
  });
}

async function adoptGoogleIdToken(idToken) {
  const client = getSupabase();
  if (!idToken || !client) return null;
  const { data, error } = await client.auth.signInWithIdToken({
    provider: 'google',
    token: idToken,
  });
  if (error) throw error;
  return data?.user || null;
}

export async function tryAutoGoogleSignIn() {
  if (!googleNativeAvailable()) return null;
  configureNative();
  try {
    if (!GoogleSignin.hasPreviousSignIn()) return null;
    const response = await GoogleSignin.signInSilently();
    if (response?.type !== 'success') return null;
    return await adoptGoogleIdToken(response.data?.idToken);
  } catch {
    return null; // No saved account or revoked — caller falls through to sign-in screen.
  }
}

export async function signInWithGoogleNative() {
  if (!googleNativeAvailable()) throw new Error('Native Google sign-in is not available in this build.');
  configureNative();
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const response = await GoogleSignin.signIn();
    if (response?.type === 'cancelled') {
      throw new Error('Google sign-in was cancelled.');
    }
    const idToken = response?.data?.idToken;
    if (!idToken) {
      throw new Error('Google sign-in did not return an ID token. Check EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID.');
    }
    return await adoptGoogleIdToken(idToken);
  } catch (err) {
    if (err?.code === statusCodes?.SIGN_IN_CANCELLED || /cancelled|canceled/i.test(String(err?.message || err))) {
      throw new Error('Google sign-in was cancelled.');
    }
    throw err;
  }
}

export async function signOutWithGoogle() {
  if (!googleNativeAvailable()) return;
  configureNative();
  try {
    await GoogleSignin.signOut();
  } catch {
    // Best-effort; the Supabase session is cleared separately.
  }
}

function parseCallbackParams(rawUrl) {
  const parsed = new URL(rawUrl);
  const query = new URLSearchParams(parsed.search || '');
  const hash = new URLSearchParams((parsed.hash || '').replace(/^#/, ''));
  return {
    get: (key) => query.get(key) || hash.get(key),
  };
}

/**
 * Web only: finish an OAuth round-trip that returned via full-page
 * redirect. Supabase sends the user back to the app origin with either
 * `?code=...` (PKCE) or `#access_token=...&refresh_token=...` in the URL;
 * the Supabase client is configured with detectSessionInUrl:false, so
 * exchange/set the session here and scrub the URL. Call once at boot,
 * after loadCloudConfig() so getSupabase() can build the client.
 * No-op on native and when the URL carries no auth params.
 */
export async function completeWebOAuthCallback() {
  if (Platform.OS !== 'web' || typeof window === 'undefined') return;
  const params = parseCallbackParams(window.location.href);
  const code = params.get('code');
  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  if (!code && !accessToken) return;

  const client = getSupabase();
  try {
    if (client && code) {
      const { error } = await client.auth.exchangeCodeForSession(code);
      if (error) throw error;
    } else if (client && accessToken && refreshToken) {
      const { error } = await client.auth.setSession({
        access_token: accessToken,
        refresh_token: refreshToken,
      });
      if (error) throw error;
    }
  } finally {
    window.history.replaceState({}, '', window.location.pathname);
  }
}

/**
 * Browser OAuth fallback (Expo Go, web, or when native sign-in is unavailable).
 * Note: requires the Google provider enabled in Supabase Auth and the redirect
 * URL (e.g. `splitr://login-callback`) added under Authentication -> URL Configuration.
 * On web the redirect target is the app's own origin ("<origin>/"), which
 * must be added under Authentication -> URL Configuration as well
 * (e.g. http://localhost:3000/ and your LAN testing origin).
 */
export async function signInWithGoogle() {
  const client = getSupabase();
  if (!client) throw new Error('App is not configured.');

  if (Platform.OS === 'web') {
    // Full-page redirect flow: supabase-js navigates to Google and back
    // to redirectTo; completeWebOAuthCallback() finishes the exchange
    // on the next boot. (The native popup helper below never resolves
    // reliably in a browser tab.)
    const redirectTo = `${window.location.origin}/`;
    const { error } = await client.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        queryParams: { access_type: 'offline', prompt: 'consent' },
      },
    });
    if (error) throw error;
    return;
  }

  const redirectTo = Linking.createURL('login-callback');

  const { data, error } = await client.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo,
      skipBrowserRedirect: true,
      queryParams: { access_type: 'offline', prompt: 'consent' },
    },
  });
  if (error) throw error;
  if (!data?.url) throw new Error('Could not start Google sign-in.');

  const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
  if (result.type !== 'success' || !result.url) {
    throw new Error('Google sign-in was cancelled.');
  }

  const params = parseCallbackParams(result.url);
  const oauthError = params.get('error_description') || params.get('error');
  if (oauthError) {
    throw new Error(decodeURIComponent(oauthError.replace(/\+/g, ' ')));
  }

  const code = params.get('code');
  if (code) {
    const { error: exchangeError } = await client.auth.exchangeCodeForSession(code);
    if (exchangeError) throw exchangeError;
    return;
  }

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  if (accessToken && refreshToken) {
    const { error: sessionError } = await client.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (sessionError) throw sessionError;
    return;
  }

  throw new Error('Google sign-in did not return a session. Check Supabase Auth redirect URLs.');
}
