import TcpSocket from 'react-native-tcp-socket';
import dgram from 'react-native-udp';
import { Platform } from 'react-native';
import { loadStore, getIdentity, upsertPeer } from './store';

// Browsers cannot open raw TCP/UDP sockets, so the offline radio only
// exists on native. On web the modules above resolve to throwing stubs
// (see metro.config.js) and every entry point below short-circuits.
export const RADIO_AVAILABLE = Platform.OS !== 'web';
export const RADIO_UNAVAILABLE_MESSAGE =
  'Offline (hotspot) mode is not available in the web version. Use online mode instead — it works in the browser.';

/**
 * Peer-to-peer radio for offline mode.
 *
 * Two channels, both over the shared Wi-Fi/hotspot LAN (no internet):
 *
 * 1. UDP broadcast + multicast discovery (port 4712): every offline device
 *    announces { deviceId, name, tcpPort, groupId, groupName, role } once a
 *    second. Joining multicast group 239.255.77.77 also acquires Android's
 *    WifiManager.MulticastLock in react-native-udp so broadcast/multicast
 *    packets are not dropped by the Wi-Fi driver.
 *
 * 2. TCP (port 4711): newline-delimited JSON messages for invites, join
 *    requests, welcomes and op-log sync.
 */
export const TCP_PORT = 4711;
export const UDP_PORT = 4712;
const UDP_BROADCAST = '255.255.255.255';
const MULTICAST_GROUP = '239.255.77.77';
const HOTSPOT_FALLBACK_BROADCASTS = [
  '192.168.43.255', // classic Android hotspot
  '192.168.137.255', // Windows mobile hotspot
  '172.20.10.255', // iOS Personal Hotspot
];
const BEACON_MS = 1000;

export function normalizeIp(ip) {
  if (!ip) return null;
  const cleaned = String(ip).trim().replace(/^::ffff:/i, '');
  if (!cleaned || cleaned === '0.0.0.0' || cleaned === '::') return null;
  return cleaned;
}

function subnetBroadcastFor(ip) {
  const clean = normalizeIp(ip);
  if (!clean) return null;
  const parts = clean.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  return `${parts[0]}.${parts[1]}.${parts[2]}.255`;
}

class Conn {
  constructor(socket) {
    this.socket = socket;
    this.buffer = '';
    this.handlers = new Set();
    this.closeHandlers = new Set();
    this.closed = false;
    // socket.address() returns the LOCAL address in react-native-tcp-socket;
    // socket.remoteAddress is the peer's address.
    this.remoteIp = normalizeIp(socket.remoteAddress);
    socket.on('data', (data) => {
      this.buffer += data.toString('utf8');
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
    const markClosed = () => {
      if (this.closed) return;
      this.closed = true;
      for (const fn of [...this.closeHandlers]) {
        try { fn(this); } catch {}
      }
    };
    socket.on('close', markClosed);
    socket.on('error', markClosed);
  }

  onMessage(fn) {
    this.handlers.add(fn);
    return () => this.handlers.delete(fn);
  }

  onClose(fn) {
    this.closeHandlers.add(fn);
    return () => this.closeHandlers.delete(fn);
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
    if (this.closed) return;
    this.closed = true;
    try { this.socket.end(); } catch {}
    try { this.socket.destroy(); } catch {}
    for (const fn of [...this.closeHandlers]) {
      try { fn(this); } catch {}
    }
  }
}

class Radio {
  constructor() {
    this.started = false;
    this.server = null;
    this.udp = null;
    this.udpReady = false;
    this.beaconTimer = null;
    this.listeners = new Set();
    this.lobby = { groupId: null, groupName: null, role: null };
    this.conns = new Set();
    this.knownSubnets = new Set();
    this.selfIp = null;
  }

  getSelfIp() {
    return this.selfIp;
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
    if (this.udpReady) this.sendBeacon();
  }

  rememberPeerIp(ip) {
    const clean = normalizeIp(ip);
    if (!clean || clean.startsWith('127.')) return;
    const bcast = subnetBroadcastFor(clean);
    if (bcast && bcast !== UDP_BROADCAST) {
      this.knownSubnets.add(bcast);
    }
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

  isAvailable() {
    return RADIO_AVAILABLE;
  }

  async start() {
    if (this.started) return this;
    await loadStore();
    this.started = true;
    if (!RADIO_AVAILABLE) {
      this.emit({ kind: 'unavailable' });
      return this;
    }

    // --- TCP listener ---
    try {
      const server = TcpSocket.createServer((socket) => {
        const conn = new Conn(socket);
        this.rememberPeerIp(conn.remoteIp);
        this.conns.add(conn);
        conn.onMessage((msg) => {
          this.emit({ kind: msg.kind, msg, fromIp: conn.remoteIp, conn });
        });
        conn.onClose(() => this.conns.delete(conn));
      });
      server.on('error', (err) => {
        console.warn('[offline-radio] TCP server error', err?.message || err);
      });
      server.listen({ port: TCP_PORT, host: '0.0.0.0', reuseAddress: true }, () => {
        // Listening on TCP_PORT
      });
      this.server = server;
    } catch (e) {
      console.warn('[offline-radio] TCP server failed', e?.message || e);
    }

    // --- UDP discovery (broadcast + multicast) ---
    try {
      let udp;
      try {
        udp = dgram.createSocket({ type: 'udp4', reusePort: true });
      } catch {
        udp = dgram.createSocket('udp4');
      }
      udp.on('error', (err) => {
        console.warn('[offline-radio] UDP error', err?.message || err);
      });
      udp.on('message', (buf, rinfo) => {
        let msg;
        try { msg = JSON.parse(buf.toString('utf8')); } catch { return; }
        if (!msg || msg.type !== 'presence' || !msg.deviceId) return;
        const ip = normalizeIp(rinfo && rinfo.address);
        this.rememberPeerIp(ip);

        const me = getIdentity();
        if (me && msg.deviceId === me.deviceId) {
          if (ip && !ip.startsWith('127.') && ip !== this.selfIp) {
            this.selfIp = ip;
            this.emit({ kind: 'self_ip', ip });
          }
          return;
        }

        const peer = {
          deviceId: msg.deviceId,
          name: msg.name || 'Device',
          ip,
          tcpPort: msg.tcpPort || TCP_PORT,
          groupId: msg.groupId || null,
          groupName: msg.groupName || null,
          role: msg.role || null,
        };
        upsertPeer(peer);
        this.emit({ kind: 'peer', peer });
      });
      this.udp = udp;
      udp.bind(UDP_PORT, '0.0.0.0', (err) => {
        if (err) {
          console.warn('[offline-radio] UDP bind failed', err?.message || err);
          return;
        }
        this.udpReady = true;
        try { udp.setBroadcast(true); } catch {}
        try { udp.addMembership(MULTICAST_GROUP); } catch {}
        try { udp.setMulticastTTL(4); } catch {}
        this.sendBeacon();
      });
    } catch (e) {
      console.warn('[offline-radio] UDP failed', e?.message || e);
    }

    this.beaconTimer = setInterval(() => this.sendBeacon(), BEACON_MS);
    return this;
  }

  sendBeacon() {
    if (!this.udp || !this.udpReady) return;
    const p = this.presence();
    if (!p) return;
    const payload = JSON.stringify(p);
    // Send to multicast group, limited broadcast, common hotspot subnets, and
    // any learned peer/self /24 subnet.
    const targets = new Set([
      MULTICAST_GROUP,
      UDP_BROADCAST,
      ...HOTSPOT_FALLBACK_BROADCASTS,
      ...this.knownSubnets,
    ]);
    for (const target of targets) {
      try {
        this.udp.send(payload, undefined, undefined, UDP_PORT, target, () => {});
      } catch {}
    }
  }

  /** Open a TCP connection to a peer. Resolves with a Conn wrapper. */
  connectTo(ip, port = TCP_PORT, timeoutMs = 6000) {
    if (!RADIO_AVAILABLE) {
      return Promise.reject(new Error(RADIO_UNAVAILABLE_MESSAGE));
    }
    const cleanIp = normalizeIp(ip);
    return new Promise((resolve, reject) => {
      if (!cleanIp) {
        reject(new Error('No address for this device yet — wait for it to appear, or enter its IP manually.'));
        return;
      }
      let settled = false;
      let socket;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { socket?.destroy(); } catch {}
          reject(new Error(`Timed out connecting to ${cleanIp}. Is Splitr open on that device and on the same Wi-Fi?`));
        }
      }, timeoutMs);

      try {
        socket = TcpSocket.connect({ port, host: cleanIp }, () => {
          if (settled) {
            try { socket.destroy(); } catch {}
            return;
          }
          settled = true;
          clearTimeout(timer);
          this.rememberPeerIp(cleanIp);
          const conn = new Conn(socket);
          conn.remoteIp = conn.remoteIp || cleanIp;
          this.conns.add(conn);
          // Forward replies on client connections through the same event
          // stream as server-accepted ones, so one handler drives invites,
          // welcomes and sync from both directions.
          conn.onMessage((msg) => {
            this.emit({ kind: msg.kind, msg, fromIp: conn.remoteIp, conn });
          });
          conn.onClose(() => this.conns.delete(conn));
          resolve(conn);
        });
      } catch (e) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(e);
        }
        return;
      }
      socket.on('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`Could not connect to ${cleanIp}. Is Splitr open on that device and on the same Wi-Fi?`));
        }
      });
    });
  }

  stop() {
    this.started = false;
    this.udpReady = false;
    this.selfIp = null;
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
    this.knownSubnets.clear();
    this.lobby = { groupId: null, groupName: null, role: null };
  }
}

export const radio = new Radio();
export { Conn };
