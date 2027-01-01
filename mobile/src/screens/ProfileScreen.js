import React, { useEffect, useState } from 'react';
import { View } from 'react-native';
import { apiGet, apiPatch } from '../api/client';
import { getSupabase } from '../lib/supabase';
import { signOutWithGoogle } from '../lib/googleAuth';
import { useAuth } from '../lib/authContext';
import { spacing } from '../theme';
import {
  Avatar, BodyText, Card, ErrorBanner, Field, MutedText, PrimaryButton, Screen, Title,
} from '../components/UI';

export default function ProfileScreen() {
  const { logout, localSession } = useAuth();
  const [profile, setProfile] = useState(null);
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    apiGet('/me').then(({ profile: p }) => {
      setProfile(p);
      setName(p.display_name);
    }).catch((err) => setError(err.message));
  }, []);

  async function save() {
    setSaving(true);
    setError('');
    setSaved(false);
    try {
      const { profile: updated } = await apiPatch('/me', { display_name: name.trim() });
      setProfile(updated);
      setSaved(true);
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Screen>
      <Title>Profile</Title>
      <ErrorBanner message={error} />
      {!profile ? <MutedText style={{ marginTop: spacing.md }}>Loading…</MutedText> : (
        <Card style={{ marginTop: spacing.md }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: spacing.md }}>
            <Avatar name={profile.display_name} color={profile.avatar_color} size={52} />
            <View style={{ marginLeft: spacing.md }}>
              <BodyText style={{ fontSize: 17, fontWeight: '700' }}>{profile.display_name}</BodyText>
              <MutedText>{profile.email}</MutedText>
            </View>
          </View>
          <Field label="Display name" value={name} onChangeText={setName} autoCapitalize="words" />
          <PrimaryButton title={saved ? 'Saved ✓' : 'Save name'} onPress={save}
            loading={saving} disabled={!name.trim()} />
        </Card>
      )}
      <PrimaryButton title="Sign out" tone="secondary" style={{ marginTop: spacing.lg }}
        onPress={async () => {
          if (logout) {
            await logout();
          } else {
            signOutWithGoogle();
            const client = getSupabase();
            if (client) await client.auth.signOut();
          }
        }} />
      {localSession ? (
        <MutedText style={{ textAlign: 'center', marginTop: spacing.sm }}>
          Hotspot session · host {localSession.hostUrl}
        </MutedText>
      ) : null}
      <MutedText style={{ textAlign: 'center', marginTop: spacing.lg }}>
        Splitr · Personal expense splitting
      </MutedText>
    </Screen>
  );
}
