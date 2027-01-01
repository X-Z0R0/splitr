/**
 * Full end-to-end integration test against a live Splitr API + Supabase project.
 * Run: npm run test:integration
 * Env: SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, API_BASE
 * Creates temporary users/groups and deletes them in finally.
 */
require('dotenv').config();
const assert = require('node:assert/strict');
const { createClient } = require('@supabase/supabase-js');

const API_BASE = (process.env.API_BASE || '').replace(/\/+$/, '');
const URL = process.env.SUPABASE_URL;
const ANON = process.env.SUPABASE_ANON_KEY;
const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!API_BASE || !URL || !ANON || !SERVICE) {
  console.error('Set API_BASE, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY');
  process.exit(1);
}

const admin = createClient(URL, SERVICE, { auth: { persistSession: false } });
const anon = createClient(URL, ANON, { auth: { persistSession: false } });
const suffix = `${Date.now()}-${Math.floor(Math.random() * 10000)}`;
const createdUsers = [];
const createdGroups = [];
let passed = 0;

async function makeUser(name) {
  const email = `it-${name}-${suffix}@test.local`;
  const password = process.env.SPLITR_TEST_PASSWORD;
  if (!password) throw new Error('Set SPLITR_TEST_PASSWORD in the environment to run the integration test.');
  const { data, error } = await admin.auth.admin.createUser({
    email, password, email_confirm: true,
    user_metadata: { display_name: name },
  });
  if (error) throw error;
  createdUsers.push(data.user.id);
  const { data: session, error: signErr } = await anon.auth.signInWithPassword({ email, password });
  if (signErr) throw signErr;
  return { id: data.user.id, email, token: session.session.access_token };
}

async function req(token, path, { method = 'GET', body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${API_BASE}/api${path}`, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

async function check(label, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✔ ${label}`);
  } catch (err) {
    console.error(`  ✖ ${label}: ${err.message}`);
    throw err;
  }
}

(async () => {
  console.log(`Running integration suite against ${API_BASE}`);
  const A = await makeUser('Alice');
  const B = await makeUser('Bob');
  const C = await makeUser('Carol');

  await check('health endpoint returns ok', async () => {
    const r = await fetch(`${API_BASE}/health`);
    assert.equal(r.status, 200);
    assert.equal((await r.json()).ok, true);
  });

  await check('missing and invalid JWT are rejected with 401', async () => {
    assert.equal((await req(null, '/me')).status, 401);
    assert.equal((await req('not-a-jwt', '/me')).status, 401);
  });

  await check('GET /me returns auto-created profile', async () => {
    const r = await req(A.token, '/me');
    assert.equal(r.status, 200);
    assert.equal(r.data.profile.id, A.id);
    assert.equal(r.data.profile.display_name, 'Alice');
  });

  await check('PATCH /me updates display name and validates input', async () => {
    assert.equal((await req(A.token, '/me', { method: 'PATCH', body: { display_name: '' } })).status, 400);
    assert.equal((await req(A.token, '/me', { method: 'PATCH', body: { display_name: 'x'.repeat(61) } })).status, 400);
    const r = await req(A.token, '/me', { method: 'PATCH', body: { display_name: 'Alice A' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.profile.display_name, 'Alice A');
  });

  let groupId;
  await check('POST /groups validates input and creates group', async () => {
    assert.equal((await req(A.token, '/groups', { method: 'POST', body: {} })).status, 400);
    assert.equal((await req(A.token, '/groups', { method: 'POST', body: { name: 'Room', currency: 'US' } })).status, 400);
    const r = await req(A.token, '/groups', { method: 'POST', body: { name: 'Room', currency: 'INR' } });
    assert.equal(r.status, 201);
    assert.equal(r.data.group.name, 'Room');
    assert.equal(r.data.members.length, 1);
    groupId = r.data.group.id;
    createdGroups.push(groupId);
  });

  await check('RLS: non-member cannot read or modify group', async () => {
    assert.equal((await req(C.token, `/groups/${groupId}`)).status, 404);
    assert.equal((await req(C.token, `/groups/${groupId}/expenses`)).status, 404);
    assert.equal((await req(C.token, `/groups/${groupId}/settlements`)).status, 404);
    assert.equal((await req(C.token, `/groups/${groupId}/invites`)).status, 404);
    assert.equal((await req(C.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: { description: 'Hack', amount_cents: 100 },
    })).status, 404);
  });

  let inviteCode;
  await check('POST /groups/:id/invites creates valid invite and validates options', async () => {
    assert.equal((await req(A.token, `/groups/${groupId}/invites`, { method: 'POST', body: { max_uses: 0 } })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/invites`, { method: 'POST', body: { expires_in_days: 400 } })).status, 400);
    const r = await req(A.token, `/groups/${groupId}/invites`, { method: 'POST', body: { expires_in_days: 30 } });
    assert.equal(r.status, 201);
    inviteCode = r.data.invite.code;
    assert.match(inviteCode, /^[A-Z0-9]{8}$/);
    assert.equal((await req(A.token, `/groups/${groupId}/invites`)).data.invites.length >= 1, true);
  });

  await check('POST /invites/join rejects bad code and adds member via code', async () => {
    assert.equal((await req(B.token, '/invites/join', { method: 'POST', body: { code: 'INVALID1' } })).status, 400);
    const r = await req(B.token, '/invites/join', { method: 'POST', body: { code: inviteCode } });
    assert.equal(r.status, 201);
    assert.equal(r.data.group.id, groupId);
    assert.equal(r.data.members.length, 2);
    // Idempotent re-join
    assert.equal((await req(B.token, '/invites/join', { method: 'POST', body: { code: inviteCode } })).status, 201);
    // Alias route
    assert.equal((await req(C.token, `/invites/${inviteCode}/join`, { method: 'POST', body: {} })).status, 201);
  });

  await check('GET /groups lists groups for members only', async () => {
    assert.equal((await req(A.token, '/groups')).data.groups.length, 1);
    assert.equal((await req(B.token, '/groups')).data.groups.length, 1);
    const outsider = await makeUser('Outsider');
    assert.equal((await req(outsider.token, '/groups')).data.groups.length, 0);
  });

  await check('POST /groups/:id/members adds by email, handles duplicates/unknown', async () => {
    assert.equal((await req(A.token, `/groups/${groupId}/members`, { method: 'POST', body: { email: 'bad' } })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/members`, { method: 'POST', body: { email: 'nobody-x@yahoo.com' } })).status, 404);
    assert.equal((await req(A.token, `/groups/${groupId}/members`, { method: 'POST', body: { email: B.email.toUpperCase() } })).status, 201);
  });

  await check('PATCH /groups/:id only allowed for creator', async () => {
    assert.equal((await req(B.token, `/groups/${groupId}`, { method: 'PATCH', body: { name: 'Nope' } })).status, 403);
    const r = await req(A.token, `/groups/${groupId}`, { method: 'PATCH', body: { name: 'Room 2', currency: 'USD' } });
    assert.equal(r.status, 200);
    assert.equal(r.data.group.name, 'Room 2');
    await req(A.token, `/groups/${groupId}`, { method: 'PATCH', body: { name: 'Room', currency: 'INR' } });
  });

  let expenseId;
  await check('POST expense equal split + validation errors', async () => {
    assert.equal((await req(A.token, `/groups/${groupId}/expenses`, { method: 'POST', body: { description: '', amount: 100 } })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/expenses`, { method: 'POST', body: { description: 'X', amount: 0 } })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/expenses`, { method: 'POST', body: { description: 'X', amount: '1.234' } })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: { description: 'X', amount: 100, paid_by: A.id, participants: [A.id, '00000000-0000-4000-8000-000000000000'] },
    })).status, 400);
    const r = await req(A.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: { description: 'Dinner', amount: '30.01', paid_by: A.id, split_type: 'equal' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.expense.amount_cents, 3001);
    const sum = r.data.expense.splits.reduce((s, x) => s + x.share_cents, 0);
    assert.equal(sum, 3001);
    assert.equal(r.data.expense.splits.length, 3);
    expenseId = r.data.expense.id;
  });

  await check('GET /groups/:id/expenses and balance calculations', async () => {
    const r = await req(A.token, `/groups/${groupId}/expenses`);
    assert.equal(r.status, 200);
    assert.equal(r.data.expenses.length, 1);
    const detail = await req(B.token, `/groups/${groupId}`);
    assert.equal(detail.status, 200);
    assert.equal(detail.data.your_balance_cents, -1000); // 3001/3 = 1000 remainder 1 -> A gets +2001, B,C -1000
    assert.equal(detail.data.balances.reduce((s, b) => s + b.net_cents, 0), 0);
    assert.equal(detail.data.transfers.length, 2);
  });

  await check('POST expense exact and percent splits + reject bad totals', async () => {
    const badExact = await req(A.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: {
        description: 'Bad exact', amount: 1000, paid_by: A.id, split_type: 'exact',
        splits: [{ user_id: A.id, share_cents: 600 }, { user_id: B.id, share_cents: 600 }],
      },
    });
    assert.equal(badExact.status, 400);
    assert.match(badExact.data.error, /Exact shares total/);

    const exact = await req(B.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: {
        description: 'Taxi', amount: 1000, paid_by: B.id, split_type: 'exact',
        splits: [{ user_id: A.id, share_cents: 400 }, { user_id: C.id, share_cents: 600 }],
      },
    });
    assert.equal(exact.status, 201);
    assert.equal(exact.data.expense.splits.length, 2);

    const badPct = await req(A.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: {
        description: 'Bad pct', amount: 1000, paid_by: A.id, split_type: 'percent',
        participants: [A.id, B.id], values: [40, 40],
      },
    });
    assert.equal(badPct.status, 400);
    assert.match(badPct.data.error, /100/);

    const pct = await req(C.token, `/groups/${groupId}/expenses`, {
      method: 'POST', body: {
        description: 'Groceries', amount: 100, paid_by: C.id, split_type: 'percent',
        participants: [A.id, B.id, C.id], values: [33.33, 33.33, 33.34],
      },
    });
    assert.equal(pct.status, 201);
    assert.equal(pct.data.expense.splits.reduce((s, x) => s + x.share_cents, 0), 100);
  });

  await check('PATCH and DELETE expense', async () => {
    // PATCH with just amount re-apportions equally among existing participants -> valid
    const patched = await req(A.token, `/groups/${groupId}/expenses/${expenseId}`, {
      method: 'PATCH', body: { description: 'Dinner edited', amount: '5.00', paid_by: A.id, split_type: 'equal', participants: [A.id, B.id, C.id] },
    });
    assert.equal(patched.status, 200);
    assert.equal(patched.data.expense.description, 'Dinner edited');
    assert.equal(patched.data.expense.amount_cents, 500);
    // PATCH exact split with bad totals -> rejected
    assert.equal((await req(A.token, `/groups/${groupId}/expenses/${expenseId}`, {
      method: 'PATCH', body: { split_type: 'exact', participants: [A.id, B.id], values: [200, 200] },
    })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/expenses/00000000-0000-4000-8000-000000000000`, { method: 'DELETE' })).status, 404);
    assert.equal((await req(A.token, `/groups/${groupId}/expenses/${expenseId}`, { method: 'DELETE' })).status, 204);
  });

  await check('POST /settlements validates inputs and updates balances', async () => {
    assert.equal((await req(A.token, `/groups/${groupId}/settlements`, {
      method: 'POST', body: { from_user: A.id, to_user: A.id, amount: 100 },
    })).status, 400);
    assert.equal((await req(A.token, `/groups/${groupId}/settlements`, {
      method: 'POST', body: { from_user: A.id, to_user: B.id, amount: -100 },
    })).status, 400);
    const r = await req(B.token, `/groups/${groupId}/settlements`, {
      method: 'POST', body: { from_user: B.id, to_user: A.id, amount: '10.00', note: 'UPI' },
    });
    assert.equal(r.status, 201);
    assert.equal(r.data.settlement.amount_cents, 1000);
    const list = await req(A.token, `/groups/${groupId}/settlements`);
    assert.equal(list.data.settlements.length, 1);
    assert.equal(list.data.settlements[0].note, 'UPI');
    assert.equal((await req(A.token, `/groups/${groupId}/settlements/${r.data.settlement.id}`, { method: 'DELETE' })).status, 204);
  });

  await check('DELETE member blocked when balance non-zero, allowed when settled', async () => {
    assert.equal((await req(A.token, `/groups/${groupId}/members/${A.id}`, { method: 'DELETE' })).status, 409);
    // Settle everyone up, then remove C
    const detail = await req(A.token, `/groups/${groupId}`);
    assert.ok(detail.data.transfers.length > 0);
    for (const t of detail.data.transfers) {
      const from = [A, B, C].find((u) => u.id === t.from_user);
      const r = await req(from.token, `/groups/${groupId}/settlements`, {
        method: 'POST', body: { from_user: t.from_user, to_user: t.to_user, amount_cents: t.amount_cents },
      });
      assert.equal(r.status, 201);
    }
    const settled = await req(A.token, `/groups/${groupId}`);
    assert.equal(settled.data.transfers.length, 0);
    assert.equal((await req(A.token, `/groups/${groupId}/members/${C.id}`, { method: 'DELETE' })).status, 204);
  });

  await check('DELETE group (creator only)', async () => {
    assert.equal((await req(B.token, `/groups/${groupId}`, { method: 'DELETE' })).status, 403);
    assert.equal((await req(A.token, `/groups/${groupId}`, { method: 'DELETE' })).status, 204);
    assert.equal((await req(A.token, `/groups/${groupId}`)).status, 404);
  });

  console.log(`\nALL ${passed} INTEGRATION CHECKS PASSED`);
})().catch((e) => {
  console.error('\nINTEGRATION SUITE FAILED:', e.message);
  process.exitCode = 1;
}).finally(async () => {
  for (const gid of createdGroups) {
    try { await admin.from('groups').delete().eq('id', gid); } catch {}
  }
  for (const uid of createdUsers) {
    await admin.auth.admin.deleteUser(uid).catch(() => {});
  }
  console.log('Test data cleaned up');
});
