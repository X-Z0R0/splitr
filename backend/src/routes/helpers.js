const { HttpError, NotFoundError } = require('../lib/errors');
const { computeBalances } = require('../lib/balances');
const { assertUuid } = require('../lib/validate');

function unwrap(result, message = 'Database error') {
  if (result.error) throw new HttpError(500, `${message}: ${result.error.message}`);
  return result.data;
}

const EXPENSE_SELECT = [
  'id', 'group_id', 'description', 'amount_cents', 'currency', 'paid_by',
  'category', 'split_type', 'expense_date', 'created_at', 'updated_at',
  'splits:expense_splits(user_id, share_cents, percent)',
].join(', ');

async function loadGroupContext(db, groupId, userId) {
  assertUuid(groupId, 'group_id');

  const [groupResult, memberResult, expenseResult, settlementResult] = await Promise.all([
    db.from('groups').select('*').eq('id', groupId).maybeSingle(),
    db.from('group_members').select('user_id, joined_at').eq('group_id', groupId),
    db.from('expenses').select(EXPENSE_SELECT).eq('group_id', groupId)
      .order('expense_date', { ascending: false })
      .order('created_at', { ascending: false }),
    db.from('settlements').select('*').eq('group_id', groupId)
      .order('settled_at', { ascending: false }),
  ]);

  const group = unwrap(groupResult, 'Failed to load group');
  const memberRows = unwrap(memberResult, 'Failed to load group members');
  const expenses = unwrap(expenseResult, 'Failed to load expenses');
  const settlements = unwrap(settlementResult, 'Failed to load settlements');

  if (!group || !memberRows.some((m) => m.user_id === userId)) {
    throw new NotFoundError('Group not found');
  }

  const memberIds = memberRows.map((m) => m.user_id);
  const profileRows = unwrap(
    await db.from('profiles').select('id, display_name, email, avatar_color').in('id', memberIds),
    'Failed to load profiles',
  );
  const profileMap = new Map(profileRows.map((p) => [p.id, p]));
  const members = memberIds.map((id) => ({
    user_id: id,
    ...(profileMap.get(id) || { display_name: 'Unknown', email: '', avatar_color: '#4F46E5' }),
  }));

  const { balances, transfers } = computeBalances({ memberIds, expenses, settlements });
  const yourBalance = balances.find((b) => b.user_id === userId)?.net_cents ?? 0;
  const totalSpentCents = expenses.reduce((sum, e) => sum + Number(e.amount_cents), 0);

  return {
    group,
    members,
    memberIds,
    expenses,
    settlements,
    balances,
    transfers,
    your_balance_cents: yourBalance,
    total_spent_cents: totalSpentCents,
  };
}

function withMemberNames(items, members) {
  const names = new Map(members.map((m) => [m.user_id, m.display_name]));
  return items.map((item) => ({
    ...item,
    paid_by_name: names.get(item.paid_by) || 'Unknown',
    from_user_name: item.from_user ? names.get(item.from_user) || 'Unknown' : undefined,
    to_user_name: item.to_user ? names.get(item.to_user) || 'Unknown' : undefined,
    splits: (item.splits || []).map((s) => ({
      ...s,
      display_name: names.get(s.user_id) || 'Unknown',
    })),
  }));
}

module.exports = { unwrap, loadGroupContext, withMemberNames, EXPENSE_SELECT };
