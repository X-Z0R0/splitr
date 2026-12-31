/**
 * In-memory fake of the Supabase client for tests. The query/RPC engine is
 * LocalClient from src/lib/localDb.js (shared with hotspot local mode) so
 * the two never drift apart; this module just seeds a fixed set of users.
 */
const { LocalClient, blankStore } = require('../src/lib/localDb');

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444'; // outsider
const USERS = {
  [A]: { id: A, email: 'alice@test.local', user_metadata: { display_name: 'Alice' } },
  [B]: { id: B, email: 'bob@test.local', user_metadata: { display_name: 'Bob' } },
  [C]: { id: C, email: 'carol@test.local', user_metadata: { display_name: 'Carol' } },
  [D]: { id: D, email: 'dave@test.local', user_metadata: { display_name: 'Dave' } },
};
const TOKENS = { 'token-a': A, 'token-b': B, 'token-c': C, 'token-d': D };

function freshStore() {
  const profile = (id, name, email) => ({
    id, display_name: name, email, avatar_color: '#4F46E5', created_at: new Date().toISOString(),
  });
  const store = blankStore();
  store.profiles = [
    profile(A, 'Alice', 'alice@test.local'),
    profile(B, 'Bob', 'bob@test.local'),
    profile(C, 'Carol', 'carol@test.local'),
    profile(D, 'Dave', 'dave@test.local'),
  ];
  return store;
}

// FakeClient is the shared engine; tests bind it to a seeded store.
const FakeClient = LocalClient;

module.exports = { A, B, C, D, USERS, TOKENS, freshStore, FakeClient };
