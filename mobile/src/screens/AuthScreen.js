import React, { useState } from 'react';
import { View } from 'react-native';
import { supabase } from '../lib/supabase';
import { signInWithGoogle, signInWithGoogleNative, googleNativeAvailable } from '../lib/googleAuth';
import { useAuth } from '../lib/authContext';
import { colors, spacing } from '../theme';
import {
  BodyText, ErrorBanner, Field, PrimaryButton, Screen, Title, MutedText,
} from '../components/UI';

export default function AuthScreen() {
  const { enterOffline } = useAuth();
  const [mode, setMode] = useState('signin');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [googleLoading, setGoogleLoading] = useState(false);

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
        <BodyText style={{ fontWeight: '700', marginBottom: 4 }}>Offline mode (hotspot, no internet)</BodyText>
        <MutedText style={{ marginBottom: spacing.md }}>
          Phones connect directly over Wi-Fi/hotspot and sync transactions with each other.
          No server, no Termux, no accounts.
        </MutedText>
        <PrimaryButton title="Create group (host)" onPress={() => enterOffline('create')} />
        <PrimaryButton title="Join group" tone="secondary" onPress={() => enterOffline('join')} style={{ marginTop: spacing.sm }} />
      </View>

      <MutedText style={{ textAlign: 'center', marginTop: 28 }}>
        {cloudConfigured
          ? 'Your account is hosted on your own free Supabase project.'
          : 'Hotspot mode: data lives on the host phone until end-of-day sync.'}
      </MutedText>
    </Screen>
  );
}
