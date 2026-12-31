/**
 * Live-notification WebSocket tests: real sockets against the real Express
 * app + WS server, backed by the in-memory fake Supabase DB (see
 * fakeSupabase.js / api.test.js). Verifies that when one group member adds
 * an expense, the *other* members receive an `expense_added` notification
 * over /ws and the actor does not.
 */
process.env.SUPABASE_URL = process.env.SUPABASE_URL || 'http://localhost:54321';
process.env.SUPABASE_ANON_KEY = process.env.SUPABASE_ANON_KEY || 'test-anon';
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const WebSocket = require('ws');

const { A, B, C, USERS, TOKENS, freshStore, FakeClient } = require('./fakeSupabase');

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
const { initLiveNotifications, shutdownLiveNotifications, liveClientCount } = require('../src/lib/liveSocket');

let server;
let base;
let wsBase;
test.before(async () => {
  server = http.createServer(createApp());
  initLiveNotifications(server);
  await new Promise((r) => server.listen(0, r));
  base = `http://127.0.0.1:${server.address().port}`;
  wsBase = `ws://127.0.0.1:${server.address().port}/ws`;
});
test.after(() => {
  shutdownLiveNotifications();
  server.close();
});

async function req(token, path, { method = 'GET', body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

/** Connect a WS client, authenticate, and collect parsed messages. */
function connectClient(token) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsBase);
    const messages = [];
    const waiters = [];
    socket.on('message', (raw) => {
      const msg = JSON.parse(raw.toString());
      messages.push(msg);
      for (const waiter of [...waiters]) {
        if (waiter.predicate(msg)) {
          waiters.splice(waiters.indexOf(waiter), 1);
          waiter.resolve(msg);
        }
      }
    });
    socket.on('error', reject);
    socket.on('open', () => {
      socket.send(JSON.stringify({ type: 'auth', token }));
      resolve({
        socket,
        messages,
        waitFor: (predicate, timeoutMs = 3000) => new Promise((res, rej) => {
          const existing = messages.find(predicate);
          if (existing) return res(existing);
          const timer = setTimeout(() => rej(new Error(`timed out waiting for WS message; got: ${JSON.stringify(messages)}`)), timeoutMs);
          waiters.push({
            predicate,
            resolve: (m) => { clearTimeout(timer); res(m); },
          });
        }),
        close: () => socket.close(),
      });
    });
  });
}

test('expense_added is pushed to other group members over /ws, not to the actor', async () => {
  // Group with A (creator), B, C — created/joined through the real API.
  const group = await req('token-a', '/api/groups', { method: 'POST', body: { name: 'WS Room', currency: 'INR' } });
  assert.equal(group.status, 201);
  const groupId = group.data.group.id;
  const invite = await req('token-a', `/api/groups/${groupId}/invites`, { method: 'POST', body: {} });
  assert.equal((await req('token-b', '/api/invites/join', { method: 'POST', body: { code: invite.data.invite.code } })).status, 201);
  assert.equal((await req('token-c', '/api/invites/join', { method: 'POST', body: { code: invite.data.invite.code } })).status, 201);

  const alice = await connectClient('token-a');
  const bob = await connectClient('token-b');
  const carol = await connectClient('token-c');
  try {
    await alice.waitFor((m) => m.type === 'connected');
    await bob.waitFor((m) => m.type === 'connected');
    await carol.waitFor((m) => m.type === 'connected');
    assert.equal(liveClientCount(), 3);

    // Alice adds an expense -> Bob and Carol get a live notification, Alice doesn't.
    const created = await req('token-a', `/api/groups/${groupId}/expenses`, {
      method: 'POST',
      body: { description: 'Team lunch', amount: '45.00', paid_by: A, split_type: 'equal' },
    });
    assert.equal(created.status, 201);

    const forBob = await bob.waitFor((m) => m.type === 'notification' && m.expenseId === created.data.expense.id);
    assert.equal(forBob.kind, 'expense_added');
    const carolEvent = await carol.waitFor(
      (m) => m.expenseId === created.data.expense.id && m.message?.includes('Team lunch'),
    );
    assert.equal(carolEvent.kind, 'expense_added');
    assert.equal(carolEvent.groupId, groupId);
    assert.equal(carolEvent.actorId, A);
    assert.equal(carolEvent.expense.description, 'Team lunch');
    assert.equal(carolEvent.expense.amount_cents, 4500);
    assert.ok(forBob.message.includes('added'));
    assert.ok(forBob.message.includes('WS Room'));

    // Actor exclusion: Alice must receive no notification for her own expense.
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(
      alice.messages.some((m) => m.expenseId === created.data.expense.id),
      false,
    );

    // Ping/pong keepalive works.
    bob.socket.send(JSON.stringify({ type: 'ping' }));
    const pong = await bob.waitFor((m) => m.type === 'pong');
    assert.equal(pong.type, 'pong');

    // A settlement recorded by Bob (giver) notifies Alice as pending verification.
    const settlement = await req('token-b', `/api/groups/${groupId}/settlements`, {
      method: 'POST',
      body: { from_user: B, to_user: A, amount: '15.00' },
    });
    assert.equal(settlement.status, 201);
    assert.equal(settlement.data.settlement.status, 'pending');
    const pendingEvent = await alice.waitFor(
      (m) => m.settlementId === settlement.data.settlement.id,
    );
    assert.equal(pendingEvent.kind, 'settlement_pending');
    assert.ok(pendingEvent.message.includes('verify'));
  } finally {
    alice.close(); bob.close(); carol.close();
  }
});

test('unauthenticated WS connections are rejected', async () => {
  const socket = new WebSocket(wsBase);
  const closed = new Promise((resolve) => socket.on('close', (code) => resolve(code)));
  socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', token: 'not-a-real-token' })));
  const code = await closed;
  assert.equal(code, 4401);
  socket.terminate();
});
