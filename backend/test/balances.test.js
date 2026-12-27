const test = require('node:test');
const assert = require('node:assert/strict');
const { computeBalances, simplifyDebts } = require('../src/lib/balances');

test('computes net balances for a shared expense', () => {
  const result = computeBalances({
    memberIds: ['a', 'b', 'c'],
    expenses: [{
      amount_cents: 9000,
      paid_by: 'a',
      splits: [
        { user_id: 'a', share_cents: 3000 },
        { user_id: 'b', share_cents: 3000 },
        { user_id: 'c', share_cents: 3000 },
      ],
    }],
    settlements: [],
  });
  assert.deepEqual(result.balances, [
    { user_id: 'a', net_cents: 6000 },
    { user_id: 'b', net_cents: -3000 },
    { user_id: 'c', net_cents: -3000 },
  ]);
  assert.equal(result.balances.reduce((s, b) => s + b.net_cents, 0), 0);
  assert.deepEqual(result.transfers, [
    { from_user: 'b', to_user: 'a', amount_cents: 3000 },
    { from_user: 'c', to_user: 'a', amount_cents: 3000 },
  ]);
});

test('settlement reduces debt and produces fewer transfers', () => {
  const result = computeBalances({
    memberIds: ['a', 'b', 'c'],
    expenses: [{
      amount_cents: 9000,
      paid_by: 'a',
      splits: [
        { user_id: 'a', share_cents: 3000 },
        { user_id: 'b', share_cents: 3000 },
        { user_id: 'c', share_cents: 3000 },
      ],
    }],
    settlements: [{ amount_cents: 3000, from_user: 'b', to_user: 'a' }],
  });
  assert.equal(result.balances.find((b) => b.user_id === 'b').net_cents, 0);
  assert.equal(result.balances.find((b) => b.user_id === 'a').net_cents, 3000);
  assert.deepEqual(result.transfers, [
    { from_user: 'c', to_user: 'a', amount_cents: 3000 },
  ]);
});

test('simplifyDebts matches multiple creditors and debtors with at most n-1 transfers', () => {
  const transfers = simplifyDebts([
    { user_id: 'a', net_cents: 5000 },
    { user_id: 'b', net_cents: 3000 },
    { user_id: 'c', net_cents: -4000 },
    { user_id: 'd', net_cents: -4000 },
  ]);
  assert.ok(transfers.length <= 3);
  assert.equal(transfers.reduce((s, t) => s + t.amount_cents, 0), 8000);
  for (const t of transfers) {
    assert.ok(t.amount_cents > 0);
    assert.notEqual(t.from_user, t.to_user);
  }
});

test('empty group produces empty balances', () => {
  assert.deepEqual(computeBalances({ memberIds: ['a'], expenses: [], settlements: [] }), {
    balances: [{ user_id: 'a', net_cents: 0 }],
    transfers: [],
  });
});
