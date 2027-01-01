import test from 'node:test';
import assert from 'node:assert/strict';
import { computeOfflineBalances } from '../src/lib/offline/balances.js';

test('offline balances: camelCase expenses and settlements compute exact nets (no NaN)', () => {
  const members = [
    { user_id: 'dev-a', display_name: 'Deepak' },
    { user_id: 'dev-b', display_name: 'Asha' },
    { user_id: 'dev-c', display_name: 'Rohan' },
  ];
  const expenses = [
    {
      id: 'exp-1',
      paidBy: 'dev-a',
      amountCents: 30000,
      shares: [
        { memberId: 'dev-a', shareCents: 10000 },
        { memberId: 'dev-b', shareCents: 10000 },
        { memberId: 'dev-c', shareCents: 10000 },
      ],
    },
  ];
  const settlements = [
    { id: 'set-1', from: 'dev-b', to: 'dev-a', amountCents: 10000, status: 'confirmed' },
  ];

  const { balances, transfers, totalSpent } = computeOfflineBalances(members, expenses, settlements);
  assert.equal(totalSpent, 30000);
  const byId = Object.fromEntries(balances.map((b) => [b.user_id, b.net_cents]));
  assert.equal(byId['dev-a'], 10000);
  assert.equal(byId['dev-b'], 0);
  assert.equal(byId['dev-c'], -10000);
  assert.deepEqual(transfers, [
    { from_user: 'dev-c', to_user: 'dev-a', amount_cents: 10000 },
  ]);
});

test('offline balances: supports legacy snake_case ops and ignores pending/rejected settlements', () => {
  const members = [
    { user_id: 'u1', display_name: 'A' },
    { user_id: 'u2', display_name: 'B' },
  ];
  const expenses = [
    {
      id: 'e1',
      paid_by: 'u1',
      amount_cents: 1000,
      shares: [
        { user_id: 'u1', share_cents: 500 },
        { user_id: 'u2', share_cents: 500 },
      ],
    },
  ];
  const settlements = [
    { id: 's1', from_user: 'u2', to_user: 'u1', amount_cents: 500, status: 'pending' },
    { id: 's2', from_user: 'u2', to_user: 'u1', amount_cents: 500, status: 'rejected' },
  ];

  const { balances, transfers, totalSpent } = computeOfflineBalances(members, expenses, settlements);
  assert.equal(totalSpent, 1000);
  const byId = Object.fromEntries(balances.map((b) => [b.user_id, b.net_cents]));
  assert.equal(byId.u1, 500);
  assert.equal(byId.u2, -500);
  assert.deepEqual(transfers, [{ from_user: 'u2', to_user: 'u1', amount_cents: 500 }]);
});

test('offline balances: empty group returns zero total and no transfers', () => {
  const { balances, transfers, totalSpent } = computeOfflineBalances([], [], []);
  assert.equal(totalSpent, 0);
  assert.deepEqual(balances, []);
  assert.deepEqual(transfers, []);
});
