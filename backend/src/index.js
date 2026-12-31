const http = require('node:http');
const config = require('./config');
const supabase = require('./supabase');
const { createApp } = require('./app');
const { initLiveNotifications, shutdownLiveNotifications, liveClientCount } = require('./lib/liveSocket');

config.assertConfig();
const app = createApp();

const server = http.createServer(app);
initLiveNotifications(server);

// Bind to all interfaces so hotspot/LAN members can reach the host device
// in local mode; cloud deployments bind to the interface the platform gives.
const host = config.isLocal ? '0.0.0.0' : (process.env.HOST || '0.0.0.0');

server.listen(config.port, host, () => {
  console.log(`Splitr API + WebSocket listening on ${host}:${config.port} (mode: ${config.mode})`);
  if (config.isLocal) {
    console.log(`Local database: ${config.localDbPath}`);
    console.log('Other phones on the same hotspot can reach this host at its LAN IP (e.g. http://192.168.43.1:3000).');
  }
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    console.log(`\nShutting down (${signal}), ${liveClientCount()} live WS client(s) open...`);
    shutdownLiveNotifications();
    server.close(() => {
      if (supabase.localDb) supabase.localDb.flush();
      process.exit(0);
    });
    // Force-exit if sockets keep the process alive.
    setTimeout(() => {
      if (supabase.localDb) supabase.localDb.flush();
      process.exit(0);
    }, 3000).unref();
  });
}
