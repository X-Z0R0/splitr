import React, { useState } from 'react';
import { apiPost } from '../api/client';
import { spacing } from '../theme';
import {
  ErrorBanner, Field, PrimaryButton, Screen, Title, MutedText,
} from '../components/UI';

export default function JoinGroupScreen({ navigation }) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setError('');
    if (!code.trim()) return setError('Enter an invite code.');
    setLoading(true);
    try {
      const ctx = await apiPost('/invites/join', { code: code.trim().toUpperCase() });
      navigation.replace('GroupDetail', { groupId: ctx.group.id, groupName: ctx.group.name });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }
  return (
    <Screen>
      <Title>Join a group</Title>
      <MutedText style={{ marginTop: 4, marginBottom: spacing.md }}>
        Enter the invite code a friend shared with you.
      </MutedText>
      <ErrorBanner message={error} />
      <Field label="Invite code" value={code} onChangeText={(v) => setCode(v.toUpperCase())}
        placeholder="A1B2C3D4" autoCapitalize="characters" />
      <PrimaryButton title="Join group" onPress={submit} loading={loading} disabled={!code.trim()} />
    </Screen>
  );
}
