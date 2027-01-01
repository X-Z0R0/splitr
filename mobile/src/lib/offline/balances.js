/**
 * Pure balance & simplified debt computation for offline peer-to-peer mode.
 *
 * Accepts canonical camelCase fields (amountCents, paidBy, shares[].memberId/shareCents)
 * as well as legacy snake_case fields (amount_cents, paid_by, from_user, to_user)
 * so existing saved op logs remain accurate.
 */
export function computeOfflineBalances(members = [], expenses = [], settlements = []) {
  const nets = new Map(members.map((m) => [m.user_id, 0]));
  const add = (id, cents) => {
    if (!id || !Number.isFinite(cents)) return;
    nets.set(id, (nets.get(id) || 0) + cents);
  };

  for (const e of expenses) {
    const amount = Number(e.amountCents ?? e.amount_cents) || 0;
    const paidBy = e.paidBy ?? e.paid_by;
    add(paidBy, amount);
    for (const s of e.shares || []) {
      const memberId = s.memberId ?? s.user_id;
      const share = Number(s.shareCents ?? s.share_cents) || 0;
      add(memberId, -share);
    }
  }

  for (const s of settlements) {
    if (s.status === 'rejected' || s.status === 'pending') continue;
    const amount = Number(s.amountCents ?? s.amount_cents) || 0;
    const from = s.from ?? s.from_user;
    const to = s.to ?? s.to_user;
    add(from, amount);
    add(to, -amount);
  }

  const balances = members.map((m) => ({
    user_id: m.user_id,
    net_cents: nets.get(m.user_id) || 0,
  }));

  const transfers = [];
  const work = [...balances]
    .sort((a, b) => a.net_cents - b.net_cents)
    .map((b) => ({ ...b }));
  let i = 0;
  let j = work.length - 1;

  while (i < j) {
    if (work[i].net_cents >= 0) { i += 1; continue; }
    if (work[j].net_cents <= 0) { j -= 1; continue; }
    const amt = Math.min(-work[i].net_cents, work[j].net_cents);
    if (amt > 0) {
      transfers.push({ from_user: work[i].user_id, to_user: work[j].user_id, amount_cents: amt });
    }
    work[i].net_cents += amt;
    work[j].net_cents -= amt;
    if (work[i].net_cents === 0) i += 1;
    if (work[j].net_cents === 0) j -= 1;
  }

  const totalSpent = expenses.reduce(
    (sum, e) => sum + (Number(e.amountCents ?? e.amount_cents) || 0),
    0,
  );

  return { balances, transfers, nets, totalSpent };
}
