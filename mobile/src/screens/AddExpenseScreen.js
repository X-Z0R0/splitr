import React, { useState } from 'react';
import { Alert, View } from 'react-native';
import { apiDelete, apiPatch, apiPost } from '../api/client';
import { formatMoney, parseMoneyInput, todayISO } from '../lib/format';
import { useAuth } from '../lib/authContext';
import { colors, spacing } from '../theme';
import {
  BodyText, Chip, ErrorBanner, Field, MutedText, PrimaryButton, Screen, Title,
} from '../components/UI';

const SPLIT_TYPES = ['equal', 'exact', 'percent'];

function distribute(total, count) {
  const base = Math.floor(total / count);
  const extra = total - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

function makeShares(type, participants, amountCents) {
  const pot = type === 'percent' ? 10000 : (amountCents || 0);
  const parts = participants.length ? distribute(pot, participants.length) : [];
  const result = {};
  participants.forEach((id, i) => {
    result[id] = type === 'percent'
      ? (parts[i] / 100).toFixed(2)
      : (parts[i] / 100).toFixed(2);
  });
  return result;
}

export default function AddExpenseScreen({ navigation, route }) {
  const { groupId, members = [], currency = 'USD', editingExpense } = route.params;
  const { user } = useAuth();
  const isEditing = Boolean(editingExpense);

  const initialParticipants = editingExpense
    ? (editingExpense.splits || []).map((s) => s.user_id)
    : members.map((m) => m.user_id);
  const initialAmount = isEditing ? (editingExpense.amount_cents / 100).toFixed(2) : '';
  const initialType = editingExpense?.split_type || 'equal';

  const [description, setDescription] = useState(editingExpense?.description || '');
  const [amountText, setAmountText] = useState(initialAmount);
  const [paidBy, setPaidBy] = useState(editingExpense?.paid_by || user.id);
  const [expenseDate, setExpenseDate] = useState(editingExpense?.expense_date || todayISO());
  const [category, setCategory] = useState(editingExpense?.category || 'general');
  const [splitType, setSplitType] = useState(initialType);
  const [participants, setParticipants] = useState(initialParticipants);
  const [shares, setShares] = useState(() => {
    if (editingExpense && editingExpense.split_type !== 'equal') {
      const fromExpense = {};
      for (const s of editingExpense.splits || []) {
        const raw = editingExpense.split_type === 'percent'
          ? Number(s.percent || 0)
          : Number(s.share_cents || 0) / 100;
        fromExpense[s.user_id] = raw.toFixed(2);
      }
      return fromExpense;
    }
    return makeShares(initialType, initialParticipants, editingExpense?.amount_cents);
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const amountCents = parseMoneyInput(amountText);

  function toggleParticipant(id) {
    const next = participants.includes(id)
      ? participants.filter((p) => p !== id)
      : [...participants, id];
    setParticipants(next);
    setShares(makeShares(splitType, next, amountCents));
  }

  function changeType(type) {
    setSplitType(type);
    setShares(makeShares(type, participants, amountCents));
  }

  function changeAmount(text) {
    setAmountText(text);
    if (splitType === 'exact') {
      setShares(makeShares('exact', participants, parseMoneyInput(text)));
    }
  }

  function setShare(id, value) {
    setShares((prev) => ({ ...prev, [id]: value }));
  }

  const shareTotal = splitType === 'percent'
    ? Math.round(participants.reduce((s, id) => s + (Number(shares[id]) || 0), 0) * 100)
    : participants.reduce((s, id) => s + (parseMoneyInput(shares[id]) || 0), 0);

  const targetTotal = splitType === 'percent' ? 10000 : (amountCents || 0);
  const totalsMatch = shareTotal === targetTotal;

  async function submit() {
    setError('');
    if (!description.trim()) return setError('Enter a description.');
    if (!amountCents) return setError('Enter an amount greater than zero.');
    if (participants.length === 0) return setError('Select at least one participant.');
    if (splitType !== 'equal' && !totalsMatch) return setError('Split totals do not match.');

    const payload = {
      description: description.trim(),
      amount_cents: amountCents,
      paid_by: paidBy,
      category: category.trim() || 'general',
      expense_date: expenseDate,
      split_type: splitType,
    };
    if (splitType === 'equal') {
      payload.participants = participants;
    } else if (splitType === 'exact') {
      payload.splits = participants.map((id) => ({
        user_id: id,
        share_cents: parseMoneyInput(shares[id]) || 0,
      }));
    } else {
      payload.participants = participants;
      payload.values = participants.map((id) => Number(shares[id]) || 0);
    }

    setLoading(true);
    try {
      if (isEditing) {
        await apiPatch(`/groups/${groupId}/expenses/${editingExpense.id}`, payload);
      } else {
        await apiPost(`/groups/${groupId}/expenses`, payload);
      }
      navigation.goBack();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function confirmDelete() {
    Alert.alert('Delete expense?', 'This will update everyone’s balances.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiDelete(`/groups/${groupId}/expenses/${editingExpense.id}`);
            navigation.goBack();
          } catch (err) {
            setError(err.message);
          }
        },
      },
    ]);
  }

  return (
    <Screen>
      <Title>{isEditing ? 'Edit expense' : 'Add expense'}</Title>
      <ErrorBanner message={error} />

      <Field label="Description" value={description} onChangeText={setDescription}
        placeholder="Groceries, taxi, dinner…" autoCapitalize="sentences" />
      <Field label={`Amount (${currency})`} value={amountText} onChangeText={changeAmount}
        placeholder="0.00" keyboardType="decimal-pad" />
      <Field label="Date (YYYY-MM-DD)" value={expenseDate} onChangeText={setExpenseDate}
        placeholder={todayISO()} />
      <Field label="Category" value={category} onChangeText={setCategory}
        placeholder="general" autoCapitalize="none" />

      <View style={{ marginBottom: spacing.md }}>
        <MutedText style={{ marginBottom: 6 }}>Paid by</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {members.map((m) => (
            <Chip key={m.user_id} label={m.display_name} selected={paidBy === m.user_id}
              color={m.avatar_color} onPress={() => setPaidBy(m.user_id)} />
          ))}
        </View>
      </View>

      <View style={{ marginBottom: spacing.md }}>
        <MutedText style={{ marginBottom: 6 }}>Split type</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {SPLIT_TYPES.map((type) => (
            <Chip key={type} label={type.charAt(0).toUpperCase() + type.slice(1)}
              selected={splitType === type} onPress={() => changeType(type)} />
          ))}
        </View>
      </View>

      <View style={{ marginBottom: spacing.md }}>
        <MutedText style={{ marginBottom: 6 }}>Split between</MutedText>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap' }}>
          {members.map((m) => (
            <Chip key={m.user_id} label={m.display_name.split(' ')[0]}
              selected={participants.includes(m.user_id)} color={m.avatar_color}
              onPress={() => toggleParticipant(m.user_id)} />
          ))}
        </View>
      </View>

      {splitType === 'equal' ? (
        <View style={{ backgroundColor: colors.primaryLight, borderRadius: 10, padding: 12, marginBottom: spacing.md }}>
          <BodyText style={{ color: colors.primary }}>
            {participants.length ? `${formatMoney(Math.floor((amountCents || 0) / participants.length), currency)} each` : 'No participants selected'}
            {participants.length && (amountCents || 0) % participants.length
              ? ` (+1¢ to first ${(amountCents || 0) % participants.length})` : ''}
          </BodyText>
        </View>
      ) : null}

      {splitType !== 'equal' ? (
        <View style={{ marginBottom: spacing.md }}>
          <MutedText style={{ marginBottom: 8 }}>
            {splitType === 'exact' ? `Exact amounts (${currency})` : 'Percentages (%)'}
          </MutedText>
          {participants.map((id) => {
            const member = members.find((m) => m.user_id === id);
            return (
              <Field
                key={id}
                label={member?.display_name || 'Member'}
                value={shares[id] || ''}
                onChangeText={(v) => setShare(id, v)}
                keyboardType="decimal-pad"
                placeholder={splitType === 'percent' ? '0.00' : '0.00'}
              />
            );
          })}
          <BodyText style={{ color: totalsMatch ? colors.positive : colors.negative }}>
            Total: {splitType === 'percent' ? `${(shareTotal / 100).toFixed(2)}%` : formatMoney(shareTotal, currency)}
            {' · '}Expected: {splitType === 'percent' ? '100%' : formatMoney(amountCents || 0, currency)}
          </BodyText>
        </View>
      ) : null}

      <PrimaryButton title={isEditing ? 'Save changes' : 'Save expense'}
        onPress={submit} loading={loading} />

      {isEditing ? (
        <PrimaryButton title="Delete expense" tone="secondary" style={{ marginTop: spacing.sm }}
          onPress={confirmDelete} />
      ) : null}
    </Screen>
  );
}
