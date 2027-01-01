import React, { useCallback, useState } from 'react';
import { Alert, RefreshControl, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { apiDelete, apiGet, apiPost } from '../api/client';
import { cacheKeys } from '../lib/cache';
import { useCachedData } from '../lib/useCachedData';
import { formatDate, formatMoney } from '../lib/format';
import { useAuth } from '../lib/authContext';
import { colors, spacing } from '../theme';
import {
  Avatar, Badge, BodyText, Card, Chip, EmptyState, ErrorBanner, LoadingState,
  MutedText, PrimaryButton, Screen, Title,
} from '../components/UI';

const TABS = ['Expenses', 'Balances', 'Settlements'];

export default function GroupDetailScreen({ navigation, route }) {
  const { groupId, groupName } = route.params;
  const { user } = useAuth();
  const [tab, setTab] = useState('Expenses');
  const [actionError, setActionError] = useState('');
  const {
    data,
    loading,
    refreshing,
    refresh,
    error: loadError,
  } = useCachedData(cacheKeys.group(groupId), () => apiGet(`/groups/${groupId}`), [groupId]);

  const error = actionError || loadError;
  const load = useCallback((isRefresh = false) => {
    setActionError('');
    return refresh({ background: isRefresh });
  }, [refresh]);
  const setError = setActionError;

  useFocusEffect(useCallback(() => {
    refresh({ background: Boolean(data) });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refresh]));

  if (loading && !data) return <LoadingState label="Loading group…" />;

  const nameOf = (id) => data?.members.find((m) => m.user_id === id)?.display_name || 'Unknown';
  const colorOf = (id) => data?.members.find((m) => m.user_id === id)?.avatar_color || colors.primary;
  const currency = data?.group.currency || 'USD';

  function confirmDelete(kind, id) {
    Alert.alert(`Delete ${kind}?`, 'This will update everyone’s balances.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiDelete(`/groups/${groupId}/${kind === 'expense' ? 'expenses' : 'settlements'}/${id}`);
            load(true);
          } catch (err) {
            setError(err.message);
          }
        },
      },
    ]);
  }

  async function respond(settlement, action) {
    if (action === 'reject') {
      Alert.alert('Reject this payment?', 'The sender will be notified and it will not count toward balances.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Reject', style: 'destructive', onPress: () => doRespond(settlement, action) },
      ]);
      return;
    }
    doRespond(settlement, action);
  }

  async function doRespond(settlement, action) {
    try {
      await apiPost(`/groups/${groupId}/settlements/${settlement.id}/respond`, { action });
      load(true);
    } catch (err) {
      setError(err.message);
    }
  }

  function confirmDeleteSettlement(id) {
    Alert.alert('Delete payment record?', 'Only delete a payment if it was recorded in error.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          try {
            await apiDelete(`/groups/${groupId}/settlements/${id}`);
            load(true);
          } catch (err) {
            setError(err.message);
          }
        },
      },
    ]);
  }

  function renderExpense(expense) {
    return (
      <Card key={expense.id} onPress={() => navigation.navigate('AddExpense', {
        groupId, members: data.members, currency, editingExpense: expense,
      })}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <View style={{ flex: 1, paddingRight: 10 }}>
            <BodyText style={{ fontWeight: '700' }}>{expense.description}</BodyText>
            <MutedText style={{ marginTop: 3 }}>
              {expense.paid_by_name} paid · {formatDate(expense.expense_date)} · {expense.split_type}
            </MutedText>
          </View>
          <BodyText style={{ fontWeight: '700', color: colors.primary }}>
            {formatMoney(expense.amount_cents, currency)}
          </BodyText>
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 }}>
          {(expense.splits || []).map((s) => (
            <MutedText key={s.user_id} style={{ marginRight: 10 }}>
              {s.display_name.split(' ')[0]}: {formatMoney(s.share_cents, currency)}
            </MutedText>
          ))}
        </View>
      </Card>
    );
  }

  return (
    <Screen refreshControl={
      <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />
    }>
      <Title>{groupName || data?.group.name}</Title>
      <ErrorBanner message={error} />

      {data ? (
        <>
          <Card style={{ marginTop: spacing.sm }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              <View>
                <MutedText>Total spent</MutedText>
                <BodyText style={{ fontSize: 22, fontWeight: '800' }}>
                  {formatMoney(data.total_spent_cents, currency)}
                </BodyText>
              </View>
              {data.your_balance_cents > 0 ? (
                <Badge tone="positive">You get {formatMoney(data.your_balance_cents, currency)}</Badge>
              ) : data.your_balance_cents < 0 ? (
                <Badge tone="negative">You owe {formatMoney(-data.your_balance_cents, currency)}</Badge>
              ) : (
                <Badge>Settled up</Badge>
              )}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', marginTop: spacing.md }}>
              {(data.members || []).map((m) => (
                <View key={m.user_id} style={{ marginRight: 6, alignItems: 'center' }}>
                  <Avatar name={m.display_name} color={m.avatar_color} size={30} />
                </View>
              ))}
              <MutedText style={{ marginLeft: 4 }}>{data.members.length} members</MutedText>
            </View>
          </Card>

          <View style={{ flexDirection: 'row', marginBottom: spacing.md }}>
            <PrimaryButton title="+ Expense" onPress={() => navigation.navigate('AddExpense', {
              groupId, members: data.members, currency,
            })} style={{ flex: 1, marginRight: spacing.sm }} />
            <PrimaryButton title="Settle up" tone="secondary" onPress={() => navigation.navigate('AddSettlement', {
              groupId, members: data.members, currency, suggested: data.transfers.find((t) => t.from_user === user.id),
            })} style={{ flex: 1 }} />
          </View>

          <PrimaryButton title="Invite friends & manage group" tone="secondary"
            onPress={() => navigation.navigate('Invite', { groupId, groupName: data.group.name })}
            style={{ marginBottom: spacing.md }} />

          <View style={{ flexDirection: 'row', marginBottom: spacing.md }}>
            {TABS.map((t) => (
              <Chip key={t} label={t} selected={tab === t} onPress={() => setTab(t)} />
            ))}
          </View>

          {tab === 'Expenses' ? (
            data.expenses.length === 0 ? (
              <EmptyState title="No expenses yet" subtitle="Add the first expense to get started." />
            ) : (
              <>
                {data.expenses.map(renderExpense)}
                <MutedText style={{ textAlign: 'center', marginTop: 8 }}>
                  Tap an expense to edit or delete it.
                </MutedText>
              </>
            )
          ) : null}

          {tab === 'Balances' ? (
            <>
              <BodyText style={{ fontWeight: '700', marginBottom: spacing.sm }}>Suggested payments</BodyText>
              {data.transfers.length === 0 ? (
                <Card><MutedText>Everyone is settled up 🎉</MutedText></Card>
              ) : (
                data.transfers.map((t, i) => (
                  <Card key={`${t.from_user}-${t.to_user}-${i}`} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                    <View style={{ flex: 1 }}>
                      <BodyText style={{ fontWeight: '700' }}>
                        {nameOf(t.from_user)} → {nameOf(t.to_user)}
                      </BodyText>
                      <MutedText>{formatMoney(t.amount_cents, currency)}</MutedText>
                    </View>
                    <PrimaryButton title="Settle" style={{ paddingVertical: 8, paddingHorizontal: 14 }}
                      onPress={() => navigation.navigate('AddSettlement', {
                        groupId, members: data.members, currency, suggested: t,
                      })} />
                  </Card>
                ))
              )}
              <BodyText style={{ fontWeight: '700', marginTop: spacing.md, marginBottom: spacing.sm }}>
                Each member’s net balance
              </BodyText>
              {data.balances.map((b) => (
                <Card key={b.user_id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <Avatar name={nameOf(b.user_id)} color={colorOf(b.user_id)} size={32} />
                    <BodyText style={{ marginLeft: spacing.sm }}>
                      {nameOf(b.user_id)}{b.user_id === user.id ? ' (you)' : ''}
                    </BodyText>
                  </View>
                  <BodyText style={{ fontWeight: '700', color: b.net_cents >= 0 ? colors.positive : colors.negative }}>
                    {b.net_cents > 0 ? '+' : ''}{formatMoney(b.net_cents, currency)}
                  </BodyText>
                </Card>
              ))}
            </>
          ) : null}

          {tab === 'Settlements' ? (
            data.settlements.length === 0 ? (
              <EmptyState title="No payments recorded" subtitle="Record a payment when someone settles their debt." />
            ) : (
              data.settlements.map((s) => {
                const status = s.status || 'confirmed';
                const isReceiver = s.to_user === user.id;
                const isPendingMine = status === 'pending' && isReceiver;
                return (
                  <Card key={s.id} style={{ marginBottom: spacing.sm }}>
                    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                      <View style={{ flex: 1 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <BodyText style={{ fontWeight: '700' }}>
                            {s.from_user_name} → {s.to_user_name}
                          </BodyText>
                          {status === 'pending' ? (
                            <Badge>pending</Badge>
                          ) : status === 'rejected' ? (
                            <Badge tone="negative">rejected</Badge>
                          ) : null}
                        </View>
                        <MutedText>{formatDate(s.settled_at)}{s.note ? ` · ${s.note}` : ''}</MutedText>
                        {status === 'pending' ? (
                          <MutedText style={{ marginTop: 4 }}>
                            {isReceiver
                              ? 'Waiting for you to verify this payment'
                              : 'Waiting for the receiver to verify'}
                          </MutedText>
                        ) : null}
                      </View>
                      <View style={{ marginLeft: 8 }}>
                        <BodyText style={{ fontWeight: '700', color: status === 'rejected' ? colors.muted : colors.positive }}>
                          {formatMoney(s.amount_cents, currency)}
                        </BodyText>
                      </View>
                    </View>
                    {isPendingMine ? (
                      <View style={{ flexDirection: 'row', gap: spacing.sm, marginTop: 10 }}>
                        <PrimaryButton title="Verify payment" style={{ flex: 1, paddingVertical: 8, paddingHorizontal: 12 }}
                          onPress={() => respond(s, 'confirm')} />
                        <PrimaryButton title="Reject" tone="secondary" style={{ flex: 1, paddingVertical: 8, paddingHorizontal: 12 }}
                          onPress={() => respond(s, 'reject')} />
                      </View>
                    ) : (
                      <MutedText style={{ marginTop: 8, textAlign: 'right' }} onPress={() => confirmDeleteSettlement(s.id)}>
                        Delete record
                      </MutedText>
                    )}
                  </Card>
                );
              })
            )
          ) : null}
        </>
      ) : null}
    </Screen>
  );
}
