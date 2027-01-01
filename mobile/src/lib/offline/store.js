import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Offline-first local store (peer-to-peer / hotspot mode).
 *
 * Everything is an append-only op log persisted in AsyncStorage:
 *   op = { opId, groupId, deviceId (author), ts, type, entityId, data }
 *
 * Types: group_init, member, expense, expense_delete,
 *        settlement, settlement_delete
 *
 * Sync = exchanging ops. Merge rule is last-write-wins per entity,
 * ordered by (ts, opId): applying the same op set on any two phones
 * yields identical materialized state — so after a sync, both sides
 * show the same balances. Deletes are tombstone ops.
 *
 * No accounts, no server: identity is a random device id + display name
 * stored only on this phone.
 */
const KEY = 'splitr:offline-store:v1';

export function randomId(prefix = '') {
  const hex = '0123456789abcdef';
  let s = '';
  for (let i = 0; i < 16; i += 1) s += hex[Math.floor(Math.random() * 16)];
  return `${prefix}${Date.now().toString(36)}${s}`;
}

let state = null;
const listeners = new Set();

function blankState() {
  return {
    identity: null, // { deviceId, name }
    groups: {}, // groupId -> { id, name, currency, hostDeviceId, hostIp, syncToken, createdAt }
    ops: [], // op log (all groups)
    peers: {}, // deviceId -> { deviceId, name, ip, lastSeen }
  };
}

export function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function emit() {
  for (const fn of [...listeners]) {
    try { fn(state); } catch {}
  }
}

export async function loadStore() {
  if (state) return state;
  try {
    const raw = await AsyncStorage.getItem(KEY);
    state = raw ? { ...blankState(), ...JSON.parse(raw) } : blankState();
  } catch {
    state = blankState();
  }
  return state;
}

function getStateSync() {
  return state || blankState();
}

async function save() {
  try {
    await AsyncStorage.setItem(KEY, JSON.stringify(state));
  } catch {}
  emit();
}

export function getState() {
  return getStateSync();
}

export function getIdentity() {
  return getStateSync().identity;
}

export async function setIdentityName(name) {
  await loadStore();
  const clean = String(name || '').trim().slice(0, 40);
  if (!state.identity) {
    state.identity = { deviceId: randomId('dev-'), name: clean || 'Member' };
  } else {
    state.identity = { ...state.identity, name: clean || state.identity.name };
  }
  await save();
  return state.identity;
}

function appendOp(groupId, type, entityId, data, authorDeviceId) {
  const me = getIdentity();
  const op = {
    opId: randomId('op-'),
    groupId,
    deviceId: authorDeviceId || (me && me.deviceId),
    ts: Date.now(),
    type,
    entityId,
    data,
  };
  state.ops.push(op);
  return op;
}

export async function createGroup({ name, currency }) {
  await loadStore();
  const me = getIdentity();
  const groupId = randomId('grp-');
  const group = {
    id: groupId,
    name: String(name || '').trim().slice(0, 60) || 'Offline group',
    currency: (String(currency || 'INR').trim().toUpperCase().slice(0, 3)) || 'INR',
    hostDeviceId: me.deviceId,
    hostIp: null, // filled in for guests when they connect to the host
    syncToken: randomId('tok-'),
    createdAt: Date.now(),
  };
  state.groups[groupId] = group;
  appendOp(groupId, 'group_init', groupId, {
    name: group.name,
    currency: group.currency,
    syncToken: group.syncToken,
    hostDeviceId: group.hostDeviceId,
  });
  appendOp(groupId, 'member', me.deviceId, { memberId: me.deviceId, name: me.name });
  await save();
  return group;
}

/** Record a group learned from a host (welcome payload or invite accept). */
export async function recordGroup(group) {
  await loadStore();
  if (!group?.id) return null;
  const existing = state.groups[group.id];
  state.groups[group.id] = { ...existing, ...group };
  await save();
  return state.groups[group.id];
}

export async function setGroupHostIp(groupId, ip) {
  await loadStore();
  if (state.groups[groupId] && ip) {
    state.groups[groupId] = { ...state.groups[groupId], hostIp: ip };
    await save();
  }
}

export async function addMemberOp(groupId, memberId, name, authorDeviceId) {
  await loadStore();
  const op = appendOp(groupId, 'member', memberId, { memberId, name: name || 'Member' }, authorDeviceId);
  await save();
  return op;
}

export async function upsertExpense(groupId, expense) {
  await loadStore();
  const entityId = expense.id || randomId('exp-');
  const op = appendOp(groupId, 'expense', entityId, { ...expense, id: entityId });
  await save();
  return op;
}

export async function deleteExpense(groupId, expenseId) {
  await loadStore();
  appendOp(groupId, 'expense_delete', expenseId, {});
  await save();
}

export async function addSettlement(groupId, settlement) {
  await loadStore();
  const entityId = settlement.id || randomId('set-');
  const op = appendOp(groupId, 'settlement', entityId, { ...settlement, id: entityId, status: 'confirmed' });
  await save();
  return op;
}

export async function deleteSettlement(groupId, settlementId) {
  await loadStore();
  appendOp(groupId, 'settlement_delete', settlementId, {});
  await save();
}

/** Merge remote ops (dedupe by opId). Returns how many were new. */
export async function applyOps(ops) {
  await loadStore();
  if (!Array.isArray(ops) || ops.length === 0) return 0;
  const seen = new Set(state.ops.map((o) => o.opId));
  let added = 0;
  for (const op of ops) {
    if (!op || !op.opId || seen.has(op.opId)) continue;
    state.ops.push(op);
    seen.add(op.opId);
    added += 1;
    // Keep group metadata in sync from group_init ops.
    if (op.type === 'group_init' && op.data) {
      const g = state.groups[op.groupId] || { id: op.groupId, createdAt: op.ts };
      state.groups[op.groupId] = {
        ...g,
        name: op.data.name || g.name,
        currency: op.data.currency || g.currency,
        syncToken: op.data.syncToken || g.syncToken,
        hostDeviceId: op.data.hostDeviceId || g.hostDeviceId,
      };
    }
  }
  if (added) await save(); else emit();
  return added;
}

export function opsForGroup(groupId) {
  return getStateSync().ops.filter((o) => o.groupId === groupId);
}

export function opIdsForGroup(groupId) {
  return opsForGroup(groupId).map((o) => o.opId);
}

/** Ops in this group that the peer (with `theirOpIds`) does not have. */
export function missingOpsFor(groupId, theirOpIds) {
  const have = new Set(theirOpIds || []);
  return opsForGroup(groupId).filter((o) => !have.has(o.opId));
}

export function upsertPeer(peer) {
  if (!state || !peer?.deviceId) return;
  const me = state.identity;
  if (me && peer.deviceId === me.deviceId) return;
  state.peers[peer.deviceId] = {
    deviceId: peer.deviceId,
    name: peer.name || 'Device',
    ip: peer.ip || (state.peers[peer.deviceId] && state.peers[peer.deviceId].ip) || null,
    groupId: peer.groupId || null,
    groupName: peer.groupName || null,
    role: peer.role || null,
    lastSeen: Date.now(),
  };
  emit();
}

export function listPeers(maxAgeMs = 8000) {
  const now = Date.now();
  return Object.values(getStateSync().peers)
    .filter((p) => now - p.lastSeen <= maxAgeMs)
    .sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export function peerIp(deviceId) {
  const p = getStateSync().peers[deviceId];
  return p && p.ip;
}

const OP_ORDER = (a, b) => (a.ts - b.ts) || String(a.opId).localeCompare(String(b.opId));

/**
 * Fold the op log into current state for one group.
 * Returns { group, members, expenses, settlements } with deleted removed.
 */
export function materialize(groupId) {
  const s = getStateSync();
  const group = s.groups[groupId] || null;
  const ops = opsForGroup(groupId).slice().sort(OP_ORDER);

  const members = new Map();
  const expenses = new Map();
  const settlements = new Map();

  for (const op of ops) {
    switch (op.type) {
      case 'member':
        if (op.data && op.data.memberId) {
          members.set(op.data.memberId, {
            user_id: op.data.memberId,
            deviceId: op.data.memberId,
            display_name: op.data.name || 'Member',
          });
        }
        break;
      case 'expense': {
        const d = op.data || {};
        const amountCents = Number(d.amountCents ?? d.amount_cents) || 0;
        const paidBy = d.paidBy || d.paid_by || null;
        const shares = Array.isArray(d.shares)
          ? d.shares.map((sh) => ({
            memberId: sh.memberId || sh.user_id,
            shareCents: Number(sh.shareCents ?? sh.share_cents) || 0,
          }))
          : [];
        expenses.set(op.entityId, {
          ...d,
          id: op.entityId,
          amountCents,
          paidBy,
          shares,
          createdAt: op.ts,
        });
        break;
      }
      case 'expense_delete':
        expenses.delete(op.entityId);
        break;
      case 'settlement': {
        const d = op.data || {};
        const amountCents = Number(d.amountCents ?? d.amount_cents) || 0;
        settlements.set(op.entityId, {
          ...d,
          id: op.entityId,
          from: d.from || d.from_user || null,
          to: d.to || d.to_user || null,
          amountCents,
          createdAt: op.ts,
        });
        break;
      }
      case 'settlement_delete':
        settlements.delete(op.entityId);
        break;
      default:
        break;
    }
  }

  const byDateDesc = (a, b) => (b.createdAt - a.createdAt);
  return {
    group,
    members: [...members.values()],
    expenses: [...expenses.values()].sort(byDateDesc),
    settlements: [...settlements.values()].sort(byDateDesc),
  };
}
