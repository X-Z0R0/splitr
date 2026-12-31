/**
 * Compute net balances and simplified settlement transfers.
 *
 * Sign convention: positive net = the group owes this person (creditor);
 * negative net = this person owes the group (debtor).
 *
 * @param {object} params
 * @param {string[]} params.memberIds
 * @param {Array} params.expenses each has amount_cents, paid_by, splits: [{user_id, share_cents}]
 * @param {Array} params.settlements each has amount_cents, from_user, to_user
 */
function computeBalances({ memberIds = [], expenses = [], settlements = [] }) {
  const net = new Map(memberIds.map((id) => [id, 0]));

  const add = (userId, delta) => {
    if (net.has(userId)) net.set(userId, net.get(userId) + delta);
  };

  for (const expense of expenses) {
    add(expense.paid_by, expense.amount_cents);
    for (const split of expense.splits || []) {
      add(split.user_id, -split.share_cents);
    }
  }

  for (const settlement of settlements) {
    // Pending and rejected settlements are not real money movement yet —
    // only confirmed ones count toward balances.
    if (settlement.status && settlement.status !== 'confirmed') continue;
    // from_user paid to_user back, so from_user's debt decreases.
    add(settlement.from_user, settlement.amount_cents);
    add(settlement.to_user, -settlement.amount_cents);
  }

  const balances = [...net.entries()]
    .map(([user_id, net_cents]) => ({ user_id, net_cents }))
    .sort((a, b) => b.net_cents - a.net_cents || a.user_id.localeCompare(b.user_id));

  return { balances, transfers: simplifyDebts(balances) };
}

/**
 * Greedy min-transfer reduction: repeatedly match the biggest creditor
 * with the biggest debtor. Deterministic and keeps transfers to at most n-1.
 */
function simplifyDebts(balances) {
  const creditors = balances
    .filter((b) => b.net_cents > 0)
    .map((b) => ({ user_id: b.user_id, amount: b.net_cents }))
    .sort((a, b) => b.amount - a.amount || a.user_id.localeCompare(b.user_id));

  const debtors = balances
    .filter((b) => b.net_cents < 0)
    .map((b) => ({ user_id: b.user_id, amount: -b.net_cents }))
    .sort((a, b) => b.amount - a.amount || a.user_id.localeCompare(b.user_id));

  const transfers = [];
  let i = 0;
  let j = 0;

  while (i < creditors.length && j < debtors.length) {
    const amount = Math.min(creditors[i].amount, debtors[j].amount);
    if (amount > 0) {
      transfers.push({
        from_user: debtors[j].user_id,
        to_user: creditors[i].user_id,
        amount_cents: amount,
      });
    }
    creditors[i].amount -= amount;
    debtors[j].amount -= amount;
    if (creditors[i].amount === 0) i += 1;
    if (debtors[j].amount === 0) j += 1;
  }

  return transfers;
}

module.exports = { computeBalances, simplifyDebts };
