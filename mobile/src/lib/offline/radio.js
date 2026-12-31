import TcpSocket from 'react-native-tcp-socket';
import dgram from 'react-native-udp';
import { loadStore, getIdentity, upsertPeer } from './store';

/**
 * Peer-to-peer radio for offline mode.
 *
 * Two channels, both over the shared Wi-Fi/hotspot LAN (no internet):
 *
 * 1. UDP broadcast discovery (port 4712): every offline device announces
 *    { deviceId, name, tcpPort, groupId, groupName, role } once a second.
 *    Android has no API to list hotspot clients, so this is how the
 *    "devices near you" list is built. Receiver IPs come from the packet
 *    source address.
 *
 * 2. TCP (port 4711): persistent-style newline-delimited JSON messages for
 *    invites, join requests, welcomes and op-log sync. Every device in an
 *    offline screen runs a listener so peers can connect to it.
 *
 * Message kinds (TCP):
 *   invite           host -> guest  { toDeviceId, groupId, groupName, syncToken, hostDeviceId, hostName }
 *   invite_response  guest -> host  { accept, deviceId, name, ops? }
 *   join_request     guest -> host  { deviceId, name, groupId? }
 *   welcome          host -> guest  { groupId, ops }        (accepts the join)
 *   join_rejected    host -> guest  { groupId }
 *   sync_hello       either         { groupId, syncToken, deviceId, opIds }
 *   sync_want        responder      { groupId, opIds }       (what I am missing)
 *   sync_ops         either         { groupId, ops }         (ops the peer lacks)
 */
export const TCP_PORT = 4711;
export const UDP_PORT = 4712;
const UDP_BROADCAST = '255.255.255.255';
const BEACON_MS = 1000;

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.handlers = new Set();
    this.closed = false;
    this.remoteIp = null;
    try {
      const addr = typeof socket.address === 'function' ? socket.address() : null;
      this.remoteIp = (addr && addr.address) || socket.remoteAddress || null;
    } catch {
      this.remoteIp = null;
    }
    socket.on('data', (data) => {
      this.buffer += data.toString();
      let idx;
      while ((idx = this.buffer.indexOf('\n')) >= 0) {
        const line = this.buffer.slice(0, idx).trim();
        this.buffer = this.buffer.slice(idx + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; }
        for (const fn of [...this.handlers]) {
          try { fn(msg, this); } catch {}
        }
      }
    });
    socket.on('close', () => { this.closed = true; });
    socket.on('error', () => { this.closed = true; });
  }

  onMessage(fn) {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }

  send(obj) {
    if (this.closed) return false;
    try {
      this.socket.write(`${JSON.stringify(obj)}\n`);
      return true;
    } catch {
      return false;
    }
  }

  close() {
    this.closed = true;
    try { this.socket.end(); } catch {}
    try { this.socket.destroy(); } catch {}
  }
}

class Radio {
  constructor() {
    this.started = false;
    this.server = null;
    this.udp = null;
    this.beaconTimer = null;
    this.listeners = new Set();
    this.lobby = { groupId: null, groupName: null, role: null };
    this.conns = new Set();
  }

  onEvent(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  emit(event) {
    for (const fn of [...this.listeners]) {
      try { fn(event); } catch {}
    }
  }

  setLobby(lobby) {
    this.lobby = { groupId: null, groupName: null, role: null, ...(lobby || {}) };
  }

  presence() {
    const me = getIdentity();
    if (!me) return null;
    return {
      type: 'presence',
      proto: 1,
      deviceId: me.deviceId,
      name: me.name,
      tcpPort: TCP_PORT,
      groupId: this.lobby.groupId || null,
      groupName: this.lobby.groupName || null,
      role: this.lobby.role || null,
      ts: Date.now(),
    };
  }

  async start() {
    if (this.started) return this;
    await loadStore();
    this.started = true;

    // --- TCP listener ---
    try {
      this.server = TcpSocket.createServer((socket) => {
        const conn = new Conn(socket);
        this.conns.add(conn);
        conn.onMessage((msg) => {
          this.emit({ kind: msg.kind, msg, fromIp: conn.remoteIp, conn });
        });
        socket.on('close', () => this.conns.delete(conn));
      });
      this.server.listen({ port: TCP_PORT, host: '0.0.0.0' }, (err) => {
        if (err) {
          // Port busy (already listening in this process) — keep going.
          console.warn('[offline-radio] TCP listen error', err.message || err);
        }
      });
      this.server.on('error', () => {});
    } catch (e) {
      console.warn('[offline-radio] TCP server failed', e);
    }

    // --- UDP discovery ---
    try {
      this.udp = dgram.createSocket({ type: 'udp4', reusePort: true });
      this.udp.bind(UDP_PORT, () => {
        try { this.udp.setBroadcast(true); } catch {}
        this.sendBeacon();
      });
      this.udp.on('message', (buf, rinfo) => {
        let msg;
        try { msg = JSON.parse(buf.toString()); } catch { return; }
        if (!msg || msg.type !== 'presence' || !msg.deviceId) return;
        const me = getIdentity();
        if (me && msg.deviceId === me.deviceId) return;
        const peer = {
          deviceId: msg.deviceId,
          name: msg.name || 'Device',
          ip: (rinfo && rinfo.address) || null,
          tcpPort: msg.tcpPort || TCP_PORT,
          groupId: msg.groupId || null,
          groupName: msg.groupName || null,
          role: msg.role || null,
        };
        upsertPeer(peer);
        this.emit({ kind: 'peer', peer });
      });
      this.udp.on('error', () => {});
    } catch (e) {
      console.warn('[offline-radio] UDP failed', e);
    }

    this.beaconTimer = setInterval(() => this.sendBeacon(), BEACON_MS);
    return this;
  }

  sendBeacon() {
    if (!this.udp) return;
    const p = this.presence();
    if (!p) return;
    try {
      this.udp.send(JSON.stringify(p), UDP_PORT, UDP_BROADCAST, () => {});
    } catch {}
  }

  /** Open a TCP connection to a peer. Resolves with a Conn wrapper. */
  connectTo(ip, port = TCP_PORT, timeoutMs = 6000) {
    return new Promise((resolve, reject) => {
      if (!ip) {
        reject(new Error('No address for this device yet — wait for it to appear, or enter its IP manually.'));
        return;
      }
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket.destroy(); } catch {}
          reject(new Error(`Timed out connecting to ${ip}. Is Splitr open on that device and on the same Wi-Fi?`));
        }
      }, timeoutMs);

      let socket;
      try {
        socket = TcpSocket.connect({ port, host: ip }, () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const conn = new Conn(socket);
          conn.remoteIp = conn.remoteIp || ip;
          this.conns.add(conn);
          // Forward replies on client connections through the same event
          // stream as server-accepted ones, so one handler drives invites,
          // welcomes and sync from both directions.
          conn.onMessage((msg) => {
            this.emit({ kind: msg.kind, msg, fromIp: conn.remoteIp, conn });
          });
          socket.on('close', () => this.conns.delete(conn));
          resolve(conn);
        });
      } catch (e) {
        clearTimeout(timer);
        reject(e);
        return;
      }
      socket.on('error', (err) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Could not connect to ${ip}. Is Splitr open on that device and on the same Wi-Fi?`));
        }
      });
    });
  }

  stop() {
    this.started = false;
    if (this.beaconTimer) {
      clearInterval(this.beaconTimer);
      this.beaconTimer = null;
    }
    for (const conn of [...this.conns]) conn.close();
    this.conns.clear();
    try { if (this.server) this.server.close(); } catch {}
    try { if (this.udp) this.udp.close(); } catch {}
    this.server = null;
    this.udp = null;
    this.lobby = { groupId: null, groupName: null, role: null };
  }
}

export const radio = new Radio();
export { Conn };
