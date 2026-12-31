import React, { useState } from 'react';
import { Alert, View } from 'react-native';
import { apiPost } from '../api/client';
import { formatMoney, parseMoneyInput } from '../lib/format';
import { useAuth } from '../lib/authContext';
import { spacing } from '../theme';
import {
  BodyText, Chip, ErrorBanner, Field, MutedText, PrimaryButton, Screen, Title,
} from '../components/UI';

export default function AddSettlementScreen({ navigation, route }) {
  const { groupId, members = [], currency = 'USD', suggested } = route.params;
  const { user } = useAuth();
  const [fromUser, setFromUser] = useState(suggested?.from_user || user.id);
  const [toUser, setToUser] = useState(suggested?.to_user || members.find((m) => m.user_id !== user.id)?.user_id || '');
  const [amountText, setAmountText] = useState(
    suggested?.amount_cents ? (suggested.amount_cents / 100).toFixed(2) : '',
  );
  const [note, setNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    setError('');
    const amountCents = parseMoneyInput(amountText);
    if (!fromUser || !toUser) return setError('Select who paid and who received.');
    if (fromUser === toUser) return setError('Sender and recipient must be different.');
    if (!amountCents) return setError('Enter an amount greater than zero.');

    setLoading(true);
    try {
      const result = await apiPost(`/groups/${groupId}/settlements`, {
        from_user: fromUser,
        to_user: toUser,
        amount_cents: amountCents,
        note: note.trim() || null,
      });
      const pending = result?.settlement?.status === 'pending';
      navigation.goBack();
      if (pending) {
        // The group screen will show the pending badge; a brief alert keeps
        // the "waiting for verification" state obvious right after recording.
        Alert.alert('Payment recorded', 'It stays pending until the receiver verifies it. Balances update once verified.');
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <Screen>
      <Title>Record payment</Title>
      <MutedText style={{ marginTop: 4, marginBottom: spacing.md }}>
        Log money that was already paid back (UPI, cash, bank transfer…).
      </MutedText>
      {fromUser === user.id && toUser && toUser !== user.id ? (
        <View style={{ backgroundColor: '#FFFBEB', borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: '#92400E' }}>
            You're recording your own payment — it stays pending until the receiver verifies it.
          </BodyText>
        </View>
      ) : null}
      {suggested ? (
        <View style={{ backgroundColor: '#EEF2FF', borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: '#4F46E5' }}>
            Suggested: {formatMoney(suggested.amount_cents, currency)}
          </BodyText>
        </View>
      ) : null}
      <ErrorBanner message={error} />

      <MutedText style={{ marginBottom: 6 }}>From (paid by)</MutedText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md }}>
        {members.map((m) => (
          <Chip key={m.user_id} label={m.display_name} selected={fromUser === m.user_id}
            color={m.avatar_color} onPress={() => setFromUser(m.user_id)} />
        ))}
      </View>

      <MutedText style={{ marginBottom: 6 }}>To (received by)</MutedText>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginBottom: spacing.md }}>
        {members.map((m) => (
          <Chip key={m.user_id} label={m.display_name} selected={toUser === m.user_id}
            color={m.avatar_color} onPress={() => setToUser(m.user_id)} />
        ))}
      </View>

      <Field label={`Amount (${currency})`} value={amountText} onChangeText={setAmountText}
        placeholder="0.00" keyboardType="decimal-pad" />
      <Field label="Note (optional)" value={note} onChangeText={setNote}
        placeholder="UPI transfer" autoCapitalize="sentences" />

      <PrimaryButton title="Save payment" onPress={submit} loading={loading} />
    </Screen>
  );
}
