import React, { useState } from 'react';
import { View } from 'react-native';
import { supabase } from '../lib/supabase';
import { signInWithGoogle, signInWithGoogleNative, googleNativeAvailable } from '../lib/googleAuth';
import { useAuth } from '../lib/authContext';
import { normalizeHostUrl } from '../lib/localSession';
import { colors, spacing } from '../theme';
import {
  BodyText, ErrorBanner, Field, PrimaryButton, Screen, Title, MutedText,
} from '../components/UI';

export default function AuthScreen() {
  const { loginLocal } = useAuth();
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [googleLoading, setGoogleLoading] = useState(false);

  // Hotspot / local mode state
  const [hostUrl, setHostUrl] = useState('http://192.168.43.1:3000');
  const [localName, setLocalName] = useState('');
  const [localLoading, setLocalLoading] = useState(false);

  const cloudConfigured = Boolean(supabase);

  async function submit() {
    if (!supabase) return setError('Cloud mode is not configured in this build. Use Hotspot mode below, or rebuild with EXPO_PUBLIC_* set.');
    setError('');
    setInfo('');
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail.includes('@')) return setError('Enter a valid email address.');
    if (password.length < 6) return setError('Password must be at least 6 characters.');

    setLoading(true);
    try {
      if (mode === 'signup') {
        const { data, error: signUpError } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: { data: { display_name: displayName.trim() || cleanEmail.split('@')[0] } },
        });
        if (signUpError) throw signUpError;
        if (!data.session) {
          setInfo('Account created! Check your email to confirm your address, then sign in.');
          setMode('signin');
          return;
        }
      } else {
        const { error: signInError } = await supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        });
        if (signInError) throw signInError;
      }
    } catch (err) {
      setError(err.message || 'Authentication failed.');
    } finally {
      setLoading(false);
    }
  }

  async function handleGoogle() {
    if (!supabase) return setError('Cloud mode is not configured in this build.');
    setError('');
    setInfo('');
    setGoogleLoading(true);
    try {
      // Native one-tap on Android/iOS dev builds; browser OAuth elsewhere.
      if (googleNativeAvailable()) {
        try {
          await signInWithGoogleNative();
          setGoogleLoading(false);
          return;
        } catch (nativeErr) {
          // Not cancelled and not a "no account" case -> let the user try the browser flow.
          if (/cancelled|canceled/i.test(String(nativeErr.message || nativeErr))) {
            setGoogleLoading(false);
            setError(nativeErr.message);
            return;
          }
        }
      }
      await signInWithGoogle();
      setGoogleLoading(false);
    } catch (err) {
      setError(err.message || 'Google sign-in failed.');
      setGoogleLoading(false);
    }
  }

  async function handleLocal() {
    setError('');
    setInfo('');
    const host = normalizeHostUrl(hostUrl);
    const name = localName.trim();
    if (!host) return setError('Enter the host address (e.g. http://192.168.43.1:3000).');
    if (name.length < 1 || name.length > 40) return setError('Enter your name (1–40 characters).');

    setLocalLoading(true);
    try {
      // Remember the last host used on this phone.
      const response = await fetch(`${host}/api/auth/local-register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ display_name: name }),
      });
      let payload = {};
      try { payload = await response.json(); } catch {}
      if (!response.ok) {
        throw new Error(payload.error || `Host unreachable (${response.status}). Check the host address and that both phones share the hotspot Wi-Fi.`);
      }
      const token = payload?.session?.access_token;
      const user = payload?.user;
      if (!token || !user?.id) throw new Error('Host did not return a session. Is the backend running with SPLITR_MODE=local?');
      await loginLocal({ hostUrl: host, token, user });
      // App switches to the main UI automatically via AuthContext.
    } catch (err) {
      // Network failures (host offline / wrong IP) land here.
      const msg = err && err.message ? err.message : 'Could not reach the hotspot host.';
      setError(/fetch|network/i.test(msg)
        ? 'Could not reach the host. Make sure the host phone has the backend running (SPLITR_MODE=local), the hotspot is on, and this phone is connected to it.'
        : msg);
    } finally {
      setLocalLoading(false);
    }
  }

  return (
    <Screen>
      <View style={{ marginTop: 48, marginBottom: 32 }}>
        <Title style={{ color: colors.primary, fontSize: 40 }}>Splitr</Title>
        <BodyText style={{ marginTop: 6 }}>Split expenses with friends. No subscription.</BodyText>
      </View>

      <ErrorBanner message={error} />
      {info ? (
        <View style={{ backgroundColor: colors.positiveBg, borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: colors.positive }}>{info}</BodyText>
        </View>
      ) : null}

      {cloudConfigured ? (
        <>
          {mode === 'signup' ? (
            <Field label="Your name" value={displayName} onChangeText={setDisplayName}
              placeholder="Alex" autoCapitalize="words" />
          ) : null}
          <Field label="Email" value={email} onChangeText={setEmail}
            placeholder="you@example.com" keyboardType="email-address" autoCapitalize="none" />
          <Field label="Password" value={password} onChangeText={setPassword}
            placeholder="At least 6 characters" secureTextEntry />

          <PrimaryButton title={mode === 'signup' ? 'Create account' : 'Sign in'}
            onPress={submit} loading={loading} style={{ marginTop: 8 }} />

          <PrimaryButton title="Continue with Google" tone="secondary"
            onPress={handleGoogle} loading={googleLoading} style={{ marginTop: spacing.sm }} />

          <PrimaryButton
            title={mode === 'signup' ? 'Already have an account? Sign in' : 'New here? Create an account'}
            tone="secondary" onPress={() => { setMode(mode === 'signup' ? 'signin' : 'signup'); setError(''); setInfo(''); }}
            style={{ marginTop: spacing.sm }}
          />
        </>
      ) : (
        <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: '#92400E' }}>
            Cloud mode isn't configured in this build. Use Hotspot mode below — it works fully offline —
            or set the GitHub repo Variables (EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY,
            EXPO_PUBLIC_API_URL) and rebuild for online mode.
          </BodyText>
        </View>
      )}

      <View style={{ marginTop: spacing.lg, paddingTop: spacing.md, borderTopWidth: 1, borderTopColor: colors.border }}>
        <BodyText style={{ fontWeight: '700', marginBottom: 4 }}>Hotspot mode (offline)</BodyText>
        <MutedText style={{ marginBottom: spacing.md }}>
          Connect to the host phone's hotspot. The host runs Splitr locally — no internet needed.
        </MutedText>
        <Field label="Host address" value={hostUrl} onChangeText={setHostUrl}
          placeholder="http://192.168.43.1:3000" autoCapitalize="none" keyboardType="url" />
        <Field label="Your name" value={localName} onChangeText={setLocalName}
          placeholder="e.g. Asha" autoCapitalize="words" />
        <PrimaryButton title="Connect to hotspot host" onPress={handleLocal} loading={localLoading} />
      </View>

      <MutedText style={{ textAlign: 'center', marginTop: 28 }}>
        {cloudConfigured
          ? 'Your account is hosted on your own free Supabase project.'
          : 'Hotspot mode: data lives on the host phone until end-of-day sync.'}
      </MutedText>
    </Screen>
  );
}
