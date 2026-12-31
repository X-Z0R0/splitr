/**
 * API endpoint tests against the real Express app, backed by the in-memory
 * fake Supabase DB (fakeSupabase.js). Covers auth, groups, invites,
 * expenses, balances and the settlement verification flow.
 */
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost:54321';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'test-anon';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { A, B, C, D, USERS, TOKENS, freshStore, FakeClient } = require('./fakeSupabase');

const store = freshStore();
const supabaseModule = require('../src/supabase');
Object.defineProperty(supabaseModule, 'admin', {
  configurable: true,
  value: {
    auth: {
      getUser: async (token) => {
        const user = USERS[TOKENS[token]];
        return user
          ? { data: { user }, error: null }
          : { data: { user: null }, error: { message: 'invalid token' } };
      },
    },
  },
});
supabaseModule.forUser = (token) => new FakeClient(store, TOKENS[token]);

const { createApp } = require('../src/app');

let server;
let base;
test.before(async () => {
  server = http.createServer(createApp());
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

async function req(token, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

async function makeGroupAndJoin(actorToken, memberTokens = []) {
  const group = await req(actorToken, '/api/groups', {
    method: 'POST',
    body: { name: 'Trip', currency: 'INR' },
  });
  const groupId = group.data.group.id;
  const invite = await req(actorToken, `/api/groups/${groupId}/invites`, { method: 'POST', body: {} });
  for (const token of memberTokens) {
    const joined = await req(token, '/api/invites/join', { method: 'POST', body: { code: invite.data.invite.code } });
    assert.equal(joined.status, 201, `join failed: ${JSON.stringify(joined.data)}`);
  }
  return { groupId, invite };
}

test('auth: unauthenticated and invalid tokens are rejected', async () => {
  assert.equal((await req(null, '/api/me')).status, 401);
  assert.equal((await req('garbage', '/api/me')).status, 401);
  const health = await fetch(`${base}/health`).then((r) => r.json());
  assert.equal(health.ok, true);
});

test('me: profile auto-creation and update', async () => {
  const me = await req('token-d', '/api/me');
  assert.equal(me.status, 200);
  assert.equal(me.data.profile.id, D);
  assert.equal(me.data.profile.display_name, 'Dave');
  const patch = await req('token-d', '/api/me', { method: 'PATCH', body: { display_name: 'Dave D' } });
  assert.equal(patch.status, 200);
  assert.equal(patch.data.profile.display_name, 'Dave D');
  assert.equal((await req('token-d', '/api/me', { method: 'PATCH', body: { display_name: '' } })).status, 400);
});

test('groups: create, RLS for outsiders, invite join and idempotent re-join', async () => {
  const { groupId, invite } = await makeGroupAndJoin('token-a', ['token-b', 'token-c']);

  // Outsider (Dave) cannot see or touch the group.
  assert.equal((await req('token-d', `/api/groups/${groupId}`)).status, 404);
  assert.equal((await req('token-d', `/api/groups/${groupId}/expenses`)).status, 404);
  assert.equal((await req('token-d', `/api/groups/${groupId}/settlements`)).status, 404);

  // Invite code burns a use for a real join but not for a re-join.
  const invite2 = await req('token-a', `/api/groups/${groupId}/invites`, { method: 'POST', body: { max_uses: 2 } });
  const daveJoins = await req('token-d', '/api/invites/join', { method: 'POST', body: { code: invite2.data.invite.code } });
  assert.equal(daveJoins.status, 201);
  const rejoin = await req('token-d', '/api/invites/join', { method: 'POST', body: { code: invite2.data.invite.code } });
  assert.equal(rejoin.status, 201);
  const invitesAfter = await req('token-a', `/api/groups/${groupId}/invites`);
  const limited = invitesAfter.data.invites.find((i) => i.max_uses === 2);
  assert.equal(limited.uses, 1, 're-join must not burn another use');
  const invitesNow = await req('token-a', `/api/groups/${groupId}/invites`);
  const firstInvite = invitesNow.data.invites.find((i) => i.code === invite.data.invite.code);
  assert.equal(firstInvite.uses, 2, 'each real join burns a use');
});

test('expenses: equal/exact/percent POST validation and computation', async () => {
  const { groupId } = await makeGroupAndJoin('token-a', ['token-b']);

  const badAmount = await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST', body: { description: 'X', amount: 0 },
  });
  assert.equal(badAmount.status, 400);
  const badDate = await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST', body: { description: 'X', amount: 10, expense_date: '2026-02-31' },
  });
  assert.equal(badDate.status, 400, 'impossible dates must be rejected');

  const equal = await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST',
    body: { description: 'Dinner', amount: '30.01', paid_by: A, split_type: 'equal' },
  });
  assert.equal(equal.status, 201);
  assert.equal(equal.data.expense.amount_cents, 3001);
  assert.equal(equal.data.expense.splits.reduce((s, x) => s + x.share_cents, 0), 3001);
  assert.equal(equal.data.expense.splits.length, 2);

  const badExact = await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST',
    body: {
      description: 'Bad exact', amount: 1000, paid_by: A, split_type: 'exact',
      splits: [{ user_id: A, share_cents: 600 }, { user_id: B, share_cents: 600 }],
    },
  });
  assert.equal(badExact.status, 400);
  assert.match(badExact.data.error, /Exact shares total/);

  const pct = await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST',
    body: {
      description: 'Groceries', amount: 100, paid_by: A, split_type: 'percent',
      participants: [A, B], values: [30, 70],
    },
  });
  assert.equal(pct.status, 201);
  assert.equal(pct.data.expense.splits.reduce((s, x) => s + x.share_cents, 0), 100);
  const pctExpenseId = pct.data.expense.id;

  // PATCH a percent expense without values must carry over percentages.
  const pctPatch = await req('token-a', `/api/groups/${groupId}/expenses/${pctExpenseId}`, {
    method: 'PATCH', body: { amount: '2.00' },
  });
  assert.equal(pctPatch.status, 200);
  assert.equal(pctPatch.data.expense.amount_cents, 200);
  assert.equal(pctPatch.data.expense.splits.reduce((s, x) => s + x.share_cents, 0), 200);
  const aShare = pctPatch.data.expense.splits.find((s) => s.user_id === A);
  assert.equal(aShare.percent, 30);

  // DELETE works and unknown ids 404.
  assert.equal((await req('token-a', `/api/groups/${groupId}/expenses/00000000-0000-4000-8000-000000000000`, { method: 'DELETE' })).status, 404);
  assert.equal((await req('token-a', `/api/groups/${groupId}/expenses/${pctExpenseId}`, { method: 'DELETE' })).status, 204);
});

test('balances: only confirmed settlements count', async () => {
  const { groupId } = await makeGroupAndJoin('token-a', ['token-b']);
  await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST',
    body: { description: 'Hotel', amount: '200.00', paid_by: A, split_type: 'equal' },
  });
  // Giver records: Bob pays Alice -> pending, no effect on balances yet.
  const pending = await req('token-b', `/api/groups/${groupId}/settlements`, {
    method: 'POST',
    body: { from_user: B, to_user: A, amount: '100.00', note: 'UPI' },
  });
  assert.equal(pending.status, 201);
  assert.equal(pending.data.settlement.status, 'pending');

  let detail = await req('token-a', `/api/groups/${groupId}`);
  assert.equal(detail.data.your_balance_cents, 10000, 'pending settlement must not shift balances');

  // Duplicate pending record of the same payment -> 409.
  const duplicate = await req('token-b', `/api/groups/${groupId}/settlements`, {
    method: 'POST',
    body: { from_user: B, to_user: A, amount: '100.00' },
  });
  assert.equal(duplicate.status, 409);

  detail = await req('token-a', `/api/groups/${groupId}`);
  assert.equal(detail.data.transfers.length, 1);

  // Receiver confirms -> balances shift.
  const confirmed = await req('token-a', `/api/groups/${groupId}/settlements/${pending.data.settlement.id}/respond`, {
    method: 'POST', body: { action: 'confirm' },
  });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.data.settlement.status, 'confirmed');
  assert.equal(confirmed.data.settlement.from_user_name, 'Bob');
  assert.equal(confirmed.data.settlement.to_user_name, 'Alice');

  detail = await req('token-a', `/api/groups/${groupId}`);
  assert.equal(detail.data.your_balance_cents, 0);

  // Settlements recorded by the receiver are confirmed immediately.
  const receiverRecorded = await req('token-a', `/api/groups/${groupId}/settlements`, {
    method: 'POST',
    body: { from_user: B, to_user: A, amount: '50.00', note: 'recorded by receiver' },
  });
  assert.equal(receiverRecorded.status, 201);
  assert.equal(receiverRecorded.data.settlement.status, 'confirmed');
});

test('settlement respond: only the receiver, and only while pending', async () => {
  const { groupId } = await makeGroupAndJoin('token-a', ['token-b']);
  const recorded = await req('token-b', `/api/groups/${groupId}/settlements`, {
    method: 'POST',
    body: { from_user: B, to_user: A, amount: '25.00' },
  });
  const id = recorded.data.settlement.id;

  // Non-receiver cannot respond.
  assert.equal((await req('token-b', `/api/groups/${groupId}/settlements/${id}/respond`, {
    method: 'POST', body: { action: 'confirm' },
  })).status, 400);
  // Invalid action.
  assert.equal((await req('token-a', `/api/groups/${groupId}/settlements/${id}/respond`, {
    method: 'POST', body: { action: 'maybe' },
  })).status, 400);
  // Reject path.
  const rejected = await req('token-a', `/api/groups/${groupId}/settlements/${id}/respond`, {
    method: 'POST', body: { action: 'reject' },
  });
  assert.equal(rejected.status, 200);
  assert.equal(rejected.data.settlement.status, 'rejected');
  // No longer pending -> second respond fails.
  assert.equal((await req('token-a', `/api/groups/${groupId}/settlements/${id}/respond`, {
    method: 'POST', body: { action: 'confirm' },
  })).status, 400);
});

test('members: add by email, unknown email 404, removal blocked while balance outstanding', async () => {
  const { groupId } = await makeGroupAndJoin('token-a', ['token-c']);
  const added = await req('token-a', `/api/groups/${groupId}/members`, {
    method: 'POST', body: { email: 'bob@test.local' },
  });
  assert.equal(added.status, 201);
  assert.equal(added.data.member.id, B);

  const unknown = await req('token-a', `/api/groups/${groupId}/members`, {
    method: 'POST', body: { email: 'nobody@example.com' },
  });
  assert.equal(unknown.status, 404);

  // Give Bob a balance, then removing him is blocked.
  await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST',
    body: { description: 'Taxi', amount: '20.00', paid_by: A, participants: [A, B] },
  });
  const blocked = await req('token-a', `/api/groups/${groupId}/members/${B}`, { method: 'DELETE' });
  assert.equal(blocked.status, 409);
  // Creator cannot be removed.
  assert.equal((await req('token-a', `/api/groups/${groupId}/members/${A}`, { method: 'DELETE' })).status, 409);
});

test('group delete: creator only, cascades to child rows', async () => {
  const { groupId } = await makeGroupAndJoin('token-a', ['token-b']);
  await req('token-a', `/api/groups/${groupId}/expenses`, {
    method: 'POST', body: { description: 'Snacks', amount: '10.00', paid_by: A },
  });
  assert.equal((await req('token-b', `/api/groups/${groupId}`, { method: 'DELETE' })).status, 403);
  assert.equal((await req('token-a', `/api/groups/${groupId}`, { method: 'DELETE' })).status, 204);
  assert.equal((await req('token-a', `/api/groups/${groupId}`)).status, 404);
});

test('settlement delete works and unknown ids 404', async () => {
  const { groupId } = await makeGroupAndJoin('token-a', ['token-b']);
  // Receiver (Bob) records the payment -> confirmed immediately.
  const st = await req('token-b', `/api/groups/${groupId}/settlements`, {
    method: 'POST', body: { from_user: A, to_user: B, amount: '10.00' },
  });
  assert.equal(st.status, 201);
  assert.equal(st.data.settlement.status, 'confirmed', 'receiver-recorded payments confirm immediately');
  assert.equal((await req('token-b', `/api/groups/${groupId}/settlements/00000000-0000-4000-8000-000000000000`, { method: 'DELETE' })).status, 404);
  assert.equal((await req('token-b', `/api/groups/${groupId}/settlements/${st.data.settlement.id}`, { method: 'DELETE' })).status, 204);
});
