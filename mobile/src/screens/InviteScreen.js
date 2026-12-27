import React, { useCallback, useState } from 'react';
import { Share, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { apiGet, apiPost } from '../api/client';
import { formatDate } from '../lib/format';
import { colors, spacing } from '../theme';
import {
  BodyText, Card, ErrorBanner, Field, MutedText, PrimaryButton, Screen, Title,
} from '../components/UI';

export default function InviteScreen({ route }) {
  const { groupId, groupName } = route.params;
  const [invites, setInvites] = useState([]);
  const [email, setEmail] = useState('');
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const load = useCallback(async () => {
    try {
      const data = await apiGet(`/groups/${groupId}/invites`);
      setInvites(data.invites);
    } catch (err) {
      setError(err.message);
    }
  }, [groupId]);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  async function createInvite() {
    setError('');
    setLoading(true);
    try {
      const { invite } = await apiPost(`/groups/${groupId}/invites`, { expires_in_days: 30 });
      setInvites((prev) => [invite, ...prev]);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  async function shareInvite(code) {
    try {
      await Share.share({
        message: `Join my Splitr group "${groupName}" with code ${code}`,
      });
    } catch {
      // user cancelled share sheet
    }
  }

  async function addByEmail() {
    setError('');
    setInfo('');
    if (!email.includes('@')) return setError('Enter a valid email.');
    setAdding(true);
    try {
      const { member } = await apiPost(`/groups/${groupId}/members`, { email: email.trim() });
      setInfo(`${member.display_name} was added to the group.`);
      setEmail('');
    } catch (err) {
      setError(err.message);
    } finally {
      setAdding(false);
    }
  }

  return (
    <Screen>
      <Title>Invite friends</Title>
      <MutedText style={{ marginTop: 4, marginBottom: spacing.md }}>{groupName}</MutedText>
      <ErrorBanner message={error} />
      {info ? (
        <View style={{ backgroundColor: colors.positiveBg, borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: colors.positive }}>{info}</BodyText>
        </View>
      ) : null}

      <PrimaryButton title="Create invite code (valid 30 days)" onPress={createInvite} loading={loading}
        style={{ marginBottom: spacing.md }} />

      {invites.map((invite) => (
        <Card key={invite.code}>
          <BodyText style={{ fontSize: 24, fontWeight: '800', letterSpacing: 3, color: colors.primary }}>
            {invite.code}
          </BodyText>
          <MutedText style={{ marginTop: 4, marginBottom: 10 }}>
            {invite.uses}{invite.max_uses ? ` / ${invite.max_uses}` : ''} uses · expires {formatDate(invite.expires_at)}
          </MutedText>
          <PrimaryButton title="Share code" tone="secondary" onPress={() => shareInvite(invite.code)} />
        </Card>
      ))}

      <View style={{ height: 1, backgroundColor: colors.border, marginVertical: spacing.md }} />
      <BodyText style={{ fontWeight: '700', marginBottom: spacing.sm }}>Or add by email</BodyText>
      <MutedText style={{ marginBottom: spacing.sm }}>
        Works for friends who already have a Splitr account.
      </MutedText>
      <Field label="Friend’s email" value={email} onChangeText={setEmail}
        placeholder="friend@example.com" keyboardType="email-address" />
      <PrimaryButton title="Add to group" onPress={addByEmail} loading={adding} disabled={!email.includes('@')} />
    </Screen>
  );
}
