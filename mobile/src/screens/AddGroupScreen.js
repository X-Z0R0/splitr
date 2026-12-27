import React, { useState } from 'react';
import { apiPost } from '../api/client';
import { spacing } from '../theme';
import {
  ErrorBanner, Field, PrimaryButton, Screen, Title, MutedText,
} from '../components/UI';

const CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'CAD', 'AUD', 'JPY', 'PKR'];

export default function AddGroupScreen({ navigation }) {
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [emails, setEmails] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setError('');
    if (!name.trim()) return setError('Enter a group name.');
    setLoading(true);
    try {
      const initialMembers = emails.split(/[,\s]+/).map((s) => s.trim()).filter(Boolean);
      const ctx = await apiPost('/groups', { name: name.trim(), currency, initial_members: initialMembers });
      navigation.replace('GroupDetail', { groupId: ctx.group.id, groupName: ctx.group.name });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen>
      <Title>New group</Title>
      <MutedText style={{ marginTop: 4, marginBottom: spacing.md }}>
        For roommates, trips, dinners, or anything shared.
      </MutedText>
      <ErrorBanner message={error} />
      <Field label="Group name" value={name} onChangeText={setName}
        placeholder="Apartment 4B" autoCapitalize="words" />
      <Field label="Currency (3-letter code)" value={currency} onChangeText={(v) => setCurrency(v.toUpperCase())}
        placeholder="USD" maxLength={3} />
      <Field label="Invite friends by email (optional)" value={emails} onChangeText={setEmails}
        placeholder="friend@example.com, another@example.com"
        keyboardType="email-address" multiline />
      <MutedText style={{ marginBottom: spacing.md }}>
        Friends must already have a Splitr account. You can also share an invite code after creating the group.
      </MutedText>
      <PrimaryButton title="Create group" onPress={submit} loading={loading} disabled={!name.trim()} />
    </Screen>
  );
}
