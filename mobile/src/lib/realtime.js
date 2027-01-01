import { getSupabase } from './supabase';
import { apiGet } from '../api/client';
import { readCache, writeCache, cacheKeys } from './cache';

let channel = null;
let currentUserId = null;
const listeners = new Set();

// ---------------------------------------------------------------------------
// Cross-source de-duplication
//
// The same database change can arrive twice: once via Supabase Realtime and
// once via the /ws notification server. Both sources are de-duplicated by
// entity id inside a 10-second window, so the user sees one toast per change.
// ---------------------------------------------------------------------------
const DEDUPE_WINDOW_MS = 10000;
const recentEvents = new Map(); // dedupeKey -> timestamp

export function notifyRealtimeEvent(event) {
  const now = Date.now();
  for (const [key, ts] of recentEvents) {
    if (now - ts > DEDUPE_WINDOW_MS) recentEvents.delete(key);
  }
  if (event.dedupeKey) {
    if (recentEvents.has(event.dedupeKey)) return false;
    recentEvents.set(event.dedupeKey, now);
  }
  for (const listener of [...listeners]) {
    try { listener(event); } catch {}
  }
  return true;
}

export function onRealtimeEvent(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

// Supabase Realtime side: key by the changed row's entity id.
export function dedupeKeyFor(type, row) {
  return `${type}:${(row && (row.id || row.user_id)) || ''}`;
}

// /ws side: key by the notification payload's entity id.
export function wsDedupeKey(kind, payload) {
  switch (kind) {
    case 'expense_added':
    case 'expense_updated':
    case 'expense_deleted':
      return `${kind}:${payload.expenseId || ''}`;
    case 'settlement_added':
    case 'settlement_pending':
      return `settlement_added:${payload.settlementId || ''}`;
    case 'settlement_confirmed':
    case 'settlement_rejected':
      return `settlement_updated:${payload.settlementId || ''}`;
    case 'settlement_deleted':
      return `settlement_deleted:${payload.settlementId || ''}`;
    case 'member_added':
      return `member_added:${(payload.member && (payload.member.id || payload.member.user_id)) || ''}`;
    default:
      return null; // unknown kinds: always notify
  }
}

/**
 * Refresh cached group detail + groups list (used after any live event).
 */
export async function refreshGroupCache(groupId) {
  const detail = await apiGet(`/groups/${groupId}`);
  await writeCache(cacheKeys.group(groupId), detail);
  const { groups } = await apiGet('/groups');
  await writeCache(cacheKeys.groups, groups);
  return { detail, groups };
}

async function handleChange(type, payload) {
  try {
    const row = payload.new || payload.old || {};
    const groupId = row.group_id;
    if (!groupId) return;

    let groups = (await readCache(cacheKeys.groups)) || [];
    const isSelfJoin = type === 'member_added' && row.user_id === currentUserId;
    const isActor = row.created_by === currentUserId || row.paid_by === currentUserId;

    if (!groups.some((g) => g.id === groupId) || isSelfJoin) {
      const fresh = await apiGet('/groups');
      groups = fresh.groups;
      await writeCache(cacheKeys.groups, groups);
    }
    if (!groups.some((g) => g.id === groupId)) return; // not our group

    const group = groups.find((g) => g.id === groupId);
    const cachedDetail = await readCache(cacheKeys.group(groupId));
    const actorId = row.created_by || row.paid_by || row.user_id;
    const actorName = cachedDetail?.members?.find((m) => m.user_id === actorId)?.display_name || 'A member';

    // Cache refresh happens regardless; the toast is skipped for our own changes.
    refreshGroupCache(groupId).catch(() => {});

    if (isActor && type !== 'member_added') return;

    const currency = group.currency || cachedDetail?.group?.currency || 'USD';
    const amount = row.amount_cents != null
      ? new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(row.amount_cents / 100)
      : '';

    let message = '';
    switch (type) {
      case 'expense_added':
        message = `${actorName} added ${amount} "${row.description || 'expense'}" in ${group.name}`;
        break;
      case 'expense_updated':
        message = `An expense was updated in ${group.name}`;
        break;
      case 'expense_deleted':
        message = `An expense was removed from ${group.name}`;
        break;
      case 'settlement_added':
        message = `A payment of ${amount} was recorded in ${group.name}`;
        break;
      case 'settlement_deleted':
        message = `A payment was removed from ${group.name}`;
        break;
      case 'member_added':
        message = isSelfJoin ? `You joined ${group.name}` : `${actorName} joined ${group.name}`;
        break;
      default:
        return;
    }

    notifyRealtimeEvent({ type, dedupeKey: dedupeKeyFor(type, row), groupId, message });
  } catch {
    // Realtime is best-effort; cached polling still keeps state fresh.
  }
}

function bind(table, event, type) {
  return channel.on(
    'postgres_changes',
    { event, schema: 'public', table },
    (payload) => handleChange(type, payload),
  );
}

/**
 * Subscribe to Supabase Realtime (WebSocket) Postgres Changes for transactions.
 * RLS ensures only changes in groups the user belongs to are delivered.
 */
export async function startRealtime(userId) {
  const supabase = getSupabase();
  if (!supabase || !userId) return;
  if (channel && currentUserId === userId) return;
  if (channel) {
    await supabase.removeChannel(channel);
    channel = null;
  }
  currentUserId = userId;

  channel = supabase.channel('splitr-transactions');
  bind('expenses', 'INSERT', 'expense_added');
  bind('expenses', 'UPDATE', 'expense_updated');
  bind('expenses', 'DELETE', 'expense_deleted');
  bind('settlements', 'INSERT', 'settlement_added');
  bind('settlements', 'DELETE', 'settlement_deleted');
  bind('group_members', 'INSERT', 'member_added');
  channel.subscribe();
}

export async function stopRealtime() {
  const supabase = getSupabase();
  if (channel && supabase) {
    await supabase.removeChannel(channel);
  }
  channel = null;
  currentUserId = null;
}
