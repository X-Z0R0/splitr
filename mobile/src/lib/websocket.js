import { getCloudConfig } from '../lib/cloudConfig';
import { getSupabase } from './supabase';
import { getLocalSession } from './localSession';
import { notifyRealtimeEvent, refreshGroupCache, wsDedupeKey } from './realtime';

/**
 * Live-notification WebSocket client.
 *
 * Mirrors the backend /ws protocol (see backend/src/lib/liveSocket.js):
 *   client -> server: {type:'auth', token} | {type:'ping'}
 *   server -> client: {type:'connected', userId} | {type:'pong'}
 *                     {type:'notification', kind, ts, ...event}
 *
 * Events are de-duplicated against Supabase Realtime by entity id, so a
 * change delivered by both sources produces a single toast. Reconnects use
 * exponential backoff (1s x 2^n, capped at 30s) and fetch a fresh access
 * token every attempt.
 */
let socket = null;
let stopped = true;
let attempts = 0;
let reconnectTimer = null;
let authed = false;

function wsUrlFor(baseUrl) {
  return String(baseUrl || getCloudConfig().apiUrl).replace(/^http/i, 'ws'); // http -> ws, https -> wss
}

async function freshToken() {
  // Hotspot/local mode: the host-minted token, no expiry to refresh.
  const local = await getLocalSession().catch(() => null);
  if (local?.token) return local.token;
  const client = getSupabase();
  if (!client) return null;
  const { data } = await client.auth.getSession();
  if (data?.session?.access_token) return data.session.access_token;
  const { data: refreshed } = await client.auth.refreshSession();
  return refreshed?.session?.access_token || null;
}

async function hostBaseUrl() {
  const local = await getLocalSession().catch(() => null);
  return local?.hostUrl || getCloudConfig().apiUrl;
}

export function startLiveSocket() {
  stopped = false;
  if (socket || reconnectTimer) return;
  attempts = 0;
  connect();
}

export function stopLiveSocket() {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (socket) {
    try { socket.close(1000, 'client stopping'); } catch {}
    socket = null;
  }
  authed = false;
}

function scheduleReconnect() {
  if (stopped || reconnectTimer) return;
  const delay = Math.min(1000 * 2 ** attempts, 30000);
  attempts += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, delay);
}

async function connect() {
  if (stopped) return;
  let token = null;
  try {
    token = await freshToken();
  } catch {}
  if (!token) {
    scheduleReconnect();
    return;
  }

  let ws;
  try {
    const baseUrl = await hostBaseUrl();
    ws = new WebSocket(wsUrlFor(baseUrl) + '/ws');
  } catch {
    scheduleReconnect();
    return;
  }
  socket = ws;
  authed = false;

  ws.onopen = () => {
    // Token via first message keeps it out of the URL and access logs.
    ws.send(JSON.stringify({ type: 'auth', token }));
  };

  ws.onmessage = (event) => {
    let msg;
    try {
      msg = JSON.parse(typeof event.data === 'string' ? event.data : event.data.toString());
    } catch {
      return;
    }
    if (msg.type === 'connected') {
      authed = true;
      attempts = 0;
      return;
    }
    if (msg.type === 'pong') return;
    if (msg.type !== 'notification' || !msg.kind) return;

    const { kind, groupId, message } = msg;
    // Toast immediately; the payload is self-contained.
    const dedupeKey = wsDedupeKey(kind, msg);
    notifyRealtimeEvent({ type: kind, dedupeKey, groupId, message });
    // Cache refresh in the background keeps screens fresh on next render.
    if (groupId) refreshGroupCache(groupId).catch(() => {});
  };

  ws.onclose = () => {
    socket = null;
    if (!stopped) scheduleReconnect();
  };

  ws.onerror = () => {
    // onclose follows and drives the backoff.
    try { ws.close(); } catch {}
  };
}
