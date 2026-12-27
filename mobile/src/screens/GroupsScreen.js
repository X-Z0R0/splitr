import React, { useCallback, useState } from 'react';
import { RefreshControl, View } from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { apiGet } from '../api/client';
import { formatMoney } from '../lib/format';
import { colors, spacing } from '../theme';
import {
  Avatar, Badge, BodyText, Card, EmptyState, ErrorBanner, LoadingState,
  MutedText, PrimaryButton, Screen, Title,
} from '../components/UI';

export default function GroupsScreen({ navigation }) {
  const [groups, setGroups] = useState(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const data = await apiGet('/groups');
      setGroups(data.groups);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useFocusEffect(useCallback(() => { load(); }, [load]));

  if (loading && groups === null) return <LoadingState label="Loading your groups…" />;

  return (
    <Screen refreshControl={
      <RefreshControl refreshing={refreshing} onRefresh={() => load(true)} tintColor={colors.primary} />
    }>
      <Title>Groups</Title>
      <MutedText style={{ marginTop: 4, marginBottom: spacing.md }}>
        Track shared expenses and settle up easily.
      </MutedText>

      <View style={{ flexDirection: 'row', marginBottom: spacing.md }}>
        <PrimaryButton title="+ New group" onPress={() => navigation.navigate('AddGroup')}
          style={{ flex: 1, marginRight: spacing.sm }} />
        <PrimaryButton title="Join code" tone="secondary" onPress={() => navigation.navigate('JoinGroup')}
          style={{ flex: 1 }} />
      </View>

      <ErrorBanner message={error} />

      {groups && groups.length === 0 ? (
        <EmptyState
          title="No groups yet"
          subtitle="Create a group for roommates, a trip, or friends — then invite them with a code."
        />
      ) : null}

      {(groups || []).map((group) => {
        const balance = group.your_balance_cents;
        return (
          <Card key={group.id} onPress={() => navigation.navigate('GroupDetail', { groupId: group.id, groupName: group.name })}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start' }}>
              <View style={{ flex: 1 }}>
                <BodyText style={{ fontSize: 17, fontWeight: '700' }}>{group.name}</BodyText>
                <MutedText style={{ marginTop: 3 }}>
                  {group.member_count} {group.member_count === 1 ? 'member' : 'members'} · {group.currency} · {formatMoney(group.total_spent_cents, group.currency)} spent
                </MutedText>
              </View>
              {balance > 0 ? (
                <Badge tone="positive">You get {formatMoney(balance, group.currency)}</Badge>
              ) : balance < 0 ? (
                <Badge tone="negative">You owe {formatMoney(-balance, group.currency)}</Badge>
              ) : (
                <Badge>Settled up</Badge>
              )}
            </View>
            <View style={{ flexDirection: 'row', marginTop: 12 }}>
              {(group.members || []).slice(0, 6).map((m) => (
                <View key={m.user_id} style={{ marginRight: -8 }}>
                  <Avatar name={m.display_name} color={m.avatar_color} size={30} />
                </View>
              ))}
            </View>
          </Card>
        );
      })}
    </Screen>
  );
}
