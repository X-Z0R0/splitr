/**
 * Live group notification WebSocket server.
 *
 * Attached to the Express http.Server and served at /ws. Clients (the mobile
 * app) authenticate with their Supabase access token, either as a ?token=
 * query param or as a first {type:'auth', token} message (preferred — keeps
 * tokens out of URLs and access logs).
 *
 * Connected sockets are tracked per user id in an in-memory registry, so
 * this suits a single API instance (Render free tier). Multi-instance
 * deployments would need a shared pub/sub (e.g. Redis) in front.
 *
 * Protocol (JSON messages):
 *   client -> server: {type:'auth', token} | {type:'ping'}
 *   server -> client: {type:'connected', userId} | {type:'pong'}
 *                     {type:'notification', kind, ts, ...event}
 *                     {type:'ping'}  (heartbeat every 25s; client must answer)
 * Auth failures close the socket with code 4401.
 */
const { WebSocketServer } = require('ws');
const supabase = require('../supabase');

const HEARTBEAT_INTERVAL_MS = 25000;
const AUTH_TIMEOUT_MS = 10000;

// userId -> Set<WebSocket>
const clients = new Map();
let wss = null;
let heartbeatTimer = null;

function isAlive(ws) {
  return ws !== undefined && ws.readyState === ws.OPEN;
}

function registerClient(userId, ws) {
  let set = clients.get(userId);
  if (!set) {
    set = new Set();
    clients.set(userId, set);
  }
  set.add(ws);
  ws._splitrUserId = userId;
  try {
    ws.send(JSON.stringify({ type: 'connected', userId }));
  } catch { /* socket closed between check and send */ }
}

function unregisterClient(ws) {
  if (ws._splitrUserId == null) return;
  const set = clients.get(ws._splitrUserId);
  if (!set) return;
  set.delete(ws);
  if (set.size === 0) clients.delete(ws._splitrUserId);
}

async function authenticate(ws, token) {
  if (ws._splitrAuthed) return;
  const { data, error } = await supabase.admin.auth.getUser(token);
  if (error || !data?.user?.id) {
    ws.close(4401, 'Unauthorized');
    return;
  }
  ws._splitrAuthed = true;
  registerClient(data.user.id, ws);
}

function sendNotification(ws, event) {
  if (!isAlive(ws)) return;
  // `event.type` names the kind of change; the envelope type is 'notification'.
  const { type: kind, ...rest } = event;
  const payload = JSON.stringify({ type: 'notification', kind, ts: Date.now(), ...rest });
  try {
    ws.send(payload);
  } catch { /* socket closed mid-send */ }
}

/**
 * Push an event to every connected socket belonging to `memberIds`,
 * excluding the actor (so users don't get a toast for their own action).
 */
function notifyGroupMembers(memberIds, event, actorUserId) {
  for (const userId of memberIds) {
    if (userId === actorUserId) continue;
    const set = clients.get(userId);
    if (!set) continue;
    for (const ws of set) sendNotification(ws, event);
  }
}

function liveClientCount() {
  let count = 0;
  for (const set of clients.values()) count += set.size;
  return count;
}

function initLiveNotifications(httpServer) {
  if (wss) return wss;

  wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req, socket, head) => {
    let pathname;
    try {
      pathname = new URL(req.url, 'http://localhost').pathname;
    } catch {
      pathname = req.url;
    }
    if (pathname !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  wss.on('connection', (ws, req) => {
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });

    let authTimeout = null;
    const finishAuth = async (token) => {
      if (authTimeout) {
        clearTimeout(authTimeout);
        authTimeout = null;
      }
      if (ws._splitrAuthed) return;
      await authenticate(ws, token);
    };

    // Query-param auth: ?token=...
    let queryToken = null;
    try {
      queryToken = new URL(req.url, 'http://localhost').searchParams.get('token');
    } catch { /* fall through to message auth */ }

    ws.on('message', async (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.type === 'ping') {
        ws.isAlive = true;
        sendNotificationRaw(ws, { type: 'pong' });
        return;
      }
      if (msg.type === 'auth' && msg.token && !ws._splitrAuthed) {
        await finishAuth(String(msg.token));
      }
    });

    if (queryToken) {
      finishAuth(queryToken);
    } else {
      // Give the client a window to send {type:'auth', token}.
      authTimeout = setTimeout(() => {
        if (!ws._splitrAuthed) ws.close(4401, 'Authentication required');
      }, AUTH_TIMEOUT_MS);
      authTimeout.unref?.();
    }

    ws.on('close', () => unregisterClient(ws));
    ws.on('error', () => unregisterClient(ws));
  });

  // Heartbeat: mark stale sockets dead and drop them.
  heartbeatTimer = setInterval(() => {
    if (!wss) return;
    for (const client of wss.clients) {
      if (client.isAlive === false) {
        client.terminate();
        continue;
      }
      client.isAlive = false;
      client.ping();
    }
  }, HEARTBEAT_INTERVAL_MS);
  heartbeatTimer.unref?.();

  return wss;
}

function sendNotificationRaw(ws, obj) {
  try {
    if (isAlive(ws)) ws.send(JSON.stringify(obj));
  } catch { /* ignore */ }
}

function shutdownLiveNotifications() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  if (wss) {
    for (const client of wss.clients) client.close(1001, 'Server shutting down');
    wss.close();
    wss = null;
  }
  clients.clear();
}

module.exports = {
  initLiveNotifications,
  shutdownLiveNotifications,
  notifyGroupMembers,
  liveClientCount,
};
