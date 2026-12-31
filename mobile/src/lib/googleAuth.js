import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { Platform } from 'react-native';
import { GoogleSignIn } from '@react-native-google-signin/google-signin';
import { supabase } from './supabase';
import { GOOGLE_WEB_CLIENT_ID } from '../config';

// Complete any pending in-app browser auth flow on app launch (web + native).
WebBrowser.maybeCompleteAuthSession();

/**
 * Native one-tap Google sign-in.
 *
 * Works in dev/prod builds on Android & iOS when the Google app is installed
 * and a Google Web client ID is configured (EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID).
 * It is NOT available in Expo Go — there, callers fall back to the browser
 * OAuth flow below.
 *
 * `tryAutoGoogleSignIn` silently picks the phone's current Google account on
 * launch; `signInWithGoogleNative` shows the account chooser once.
 */
export function googleNativeAvailable() {
  return Platform.OS !== 'web' && Boolean(GOOGLE_WEB_CLIENT_ID);
}

function configureNative() {
  if (configured || !googleNativeAvailable()) return;
  configured = true;
  GoogleSignIn.configure({
    webClientId: GOOGLE_WEB_CLIENT_ID,
    scopes: [GoogleSignIn.scopes.PROFILE, GoogleSignIn.scopes.EMAIL],
  });
}
let configured = false;

async function adoptGoogleToken(accessToken) {
  if (!accessToken || !supabase) return null;
  const { error } = await supabase.auth.setSession({ access_token: accessToken });
  if (error) throw error;
  return supabase.auth.currentUser;
}

export async function tryAutoGoogleSignIn() {
  if (!googleNativeAvailable()) return null;
  configureNative();
  try {
    // Silent: only succeeds if the phone has a Google account and the app
    // can pick it up without user interaction.
    const { data } = await GoogleSignIn.requestAccounts({
      autoOpenSignInOptions: { enabled: false },
      isAutoSignInSupported: true,
    });
    const account = data.accounts && data.accounts[0];
    if (!account) return null;
    return await adoptGoogleToken(account.accessToken);
  } catch {
    return null; // No account / cancelled — caller may still use browser flow.
  }
}

export async function signInWithGoogleNative() {
  if (!googleNativeAvailable()) throw new Error('Native Google sign-in is not available in this build.');
  configureNative();
  try {
    const { data } = await GoogleSignIn.requestAccounts({
      autoOpenSignInOptions: { enabled: true },
    });
    const account = data.accounts && data.accounts[0];
    if (!account) throw new Error('Google sign-in was cancelled.');
    return await adoptGoogleToken(account.accessToken);
  } catch (err) {
    if (err && /cancelled|canceled/i.test(String(err.message || err))) throw new Error('Google sign-in was cancelled.');
    throw err;
  }
}

export async function signOutWithGoogle() {
  if (!googleNativeAvailable()) return;
  configureNative();
  try {
    await GoogleSignIn.signOut();
  } catch {
    // Best-effort; the Supabase session is cleared separately.
  }
}

/**
 * Browser OAuth fallback (Expo Go, web, or when native one-tap is unavailable).
 */
export async function signInWithGoogle() {
  if (!supabase) throw new Error('App is not configured.');
  const redirectTo = Linking.createURL('login-callback');

  const { data, error } = await supabase.auth.signInWithOAuth({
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

  const params = new URL(result.url).searchParams;
  const code = params.get('code');
  if (code) {
    const { error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);
    if (exchangeError) throw exchangeError;
    return;
  }

  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  if (accessToken && refreshToken) {
    const { error: sessionError } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (sessionError) throw sessionError;
    return;
  }

  throw new Error('Google sign-in did not return a session. Check Supabase Auth redirect URLs.');
}
