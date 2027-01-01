import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { getSupabase } from '../lib/supabase';
import {
  clearCloudConfig, getCloudConfig, isCloudConfigured, saveCloudConfig, subscribeCloudConfig,
} from '../lib/cloudConfig';
import { signInWithGoogle, signInWithGoogleNative, googleNativeAvailable } from '../lib/googleAuth';
import { useAuth } from '../lib/authContext';
import { colors, spacing } from '../theme';
import {
  BodyText, Card, ErrorBanner, Field, PrimaryButton, Screen, Title, MutedText,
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

  const [cloudCfg, setCloudCfg] = useState(getCloudConfig);
  const [showConfig, setShowConfig] = useState(() => !isCloudConfigured(getCloudConfig()));
  const [supabaseUrl, setSupabaseUrl] = useState(cloudCfg.supabaseUrl);
  const [supabaseAnonKey, setSupabaseAnonKey] = useState(cloudCfg.supabaseAnonKey);
  const [apiUrl, setApiUrl] = useState(cloudCfg.apiUrl);
  const [googleWebClientId, setGoogleWebClientId] = useState(cloudCfg.googleWebClientId);
  const [savingConfig, setSavingConfig] = useState(false);

  useEffect(() => subscribeCloudConfig((next) => {
    setCloudCfg(next);
  }), []);

  const cloudConfigured = isCloudConfigured(cloudCfg) && Boolean(getSupabase());

  async function handleSaveConfig() {
    setError('');
    setInfo('');
    const cleanSupaUrl = supabaseUrl.trim().replace(/\/+$/, '');
    const cleanAnon = supabaseAnonKey.trim();
    const cleanApi = apiUrl.trim().replace(/\/+$/, '');
    if (!/^https?:\/\//i.test(cleanSupaUrl)) {
      return setError('Enter a valid Supabase URL (e.g. https://xxxx.supabase.co).');
    }
    if (!cleanAnon) {
      return setError('Enter your Supabase Anon / Publishable key.');
    }
    if (!/^https?:\/\//i.test(cleanApi)) {
      return setError('Enter a valid Backend API URL (e.g. https://splitr-5fbb.onrender.com).');
    }
    setSavingConfig(true);
    try {
      await saveCloudConfig({
        supabaseUrl: cleanSupaUrl,
        supabaseAnonKey: cleanAnon,
        apiUrl: cleanApi,
        googleWebClientId: googleWebClientId.trim(),
      });
      setShowConfig(false);
      setInfo('Cloud configuration saved! You can now sign in.');
    } catch (err) {
      setError(err.message || 'Could not save cloud configuration.');
    } finally {
      setSavingConfig(false);
    }
  }

  async function handleResetConfig() {
    const reset = await clearCloudConfig();
    setSupabaseUrl(reset.supabaseUrl);
    setSupabaseAnonKey(reset.supabaseAnonKey);
    setApiUrl(reset.apiUrl);
    setGoogleWebClientId(reset.googleWebClientId);
    setInfo('Cloud configuration reset to build defaults.');
  }

  async function submit() {
    const client = getSupabase();
    if (!client || !cloudConfigured) {
      setShowConfig(true);
      return setError('Cloud mode is not configured yet. Enter your Supabase & API details below.');
    }
    setError('');
    setInfo('');
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail.includes('@')) return setError('Enter a valid email address.');
    if (password.length < 6) return setError('Password must be at least 6 characters.');

    setLoading(true);
    try {
      if (mode === 'signup') {
        const { data, error: signUpError } = await client.auth.signUp({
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
        const { error: signInError } = await client.auth.signInWithPassword({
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
    const client = getSupabase();
    if (!client || !cloudConfigured) {
      setShowConfig(true);
      return setError('Cloud mode is not configured yet. Enter your Supabase & API details below.');
    }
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
            Cloud mode needs your Supabase URL, Supabase Anon Key, and Backend API URL.
            Enter them below to enable online sign-in without rebuilding the APK.
          </BodyText>
        </View>
      )}

      <PrimaryButton
        title={showConfig ? 'Hide cloud server settings' : 'Configure cloud server'}
        tone="secondary"
        onPress={() => setShowConfig((v) => !v)}
        style={{ marginTop: spacing.sm }}
      />

      {showConfig ? (
        <Card style={{ marginTop: spacing.md }}>
          <BodyText style={{ fontWeight: '700', marginBottom: 4 }}>Cloud server configuration</BodyText>
          <MutedText style={{ marginBottom: spacing.md }}>
            Saved on this device. You can also bake these in via GitHub Actions Variables or mobile/.env.
          </MutedText>
          <Field label="Supabase URL" value={supabaseUrl} onChangeText={setSupabaseUrl}
            placeholder="https://your-project.supabase.co" autoCapitalize="none" keyboardType="url" />
          <Field label="Supabase Anon Key" value={supabaseAnonKey} onChangeText={setSupabaseAnonKey}
            placeholder="eyJ..." autoCapitalize="none" />
          <Field label="Backend API URL" value={apiUrl} onChangeText={setApiUrl}
            placeholder="https://splitr-5fbb.onrender.com" autoCapitalize="none" keyboardType="url" />
          <Field label="Google Web Client ID (optional)" value={googleWebClientId} onChangeText={setGoogleWebClientId}
            placeholder="1234567890-xxxx.apps.googleusercontent.com" autoCapitalize="none" />
          <PrimaryButton title="Save cloud settings" onPress={handleSaveConfig} loading={savingConfig} />
          <PrimaryButton title="Reset to build defaults" tone="secondary" onPress={handleResetConfig} style={{ marginTop: spacing.sm }} />
        </Card>
      ) : null}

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
