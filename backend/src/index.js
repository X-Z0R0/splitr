const http = require('node:http');
const config = require('./config');
const { createApp } = require('./app');
const { initLiveNotifications, shutdownLiveNotifications } = require('./lib/liveSocket');

config.assertConfig();
const app = createApp();

const server = http.createServer(app);
initLiveNotifications(server);

server.listen(config.port, () => {
  console.log(`Splitr API + WebSocket listening on port ${config.port}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    shutdownLiveNotifications();
    server.close(() => process.exit(0));
    // Force-exit if sockets keep the process alive.
    setTimeout(() => process.exit(0), 3000).unref();
  });
}
