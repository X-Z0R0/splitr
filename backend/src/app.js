const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
const supabase = require('./supabase');
const { requireAuth } = require('./middleware/auth');
const { HttpError } = require('./lib/errors');

const meRoutes = require('./routes/me');
const groupRoutes = require('./routes/groups');
const expenseRoutes = require('./routes/expenses');
const settlementRoutes = require('./routes/settlements');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors({
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
  }));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', (req, res) => res.json({ ok: true, service: 'splitr-api', mode: config.mode }));

  // Hotspot/offline mode: local account creation. Unauthenticated by design —
  // there is no Supabase in this mode, tokens are minted by this process.
  if (config.isLocal) {
    app.post('/api/auth/local-register', (req, res, next) => {
      try {
        const displayName = String((req.body && req.body.display_name) || '').trim();
        if (displayName.length < 1 || displayName.length > 40) {
          throw new HttpError(400, 'display_name must be 1-40 characters');
        }
        const email = req.body && req.body.email ? String(req.body.email).trim().toLowerCase() : null;
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          throw new HttpError(400, 'email must be a valid address (or omit it)');
        }
        const result = supabase.admin.localCreateUser({ display_name: displayName, email });
        return res.status(201).json(result);
      } catch (err) {
        return next(err);
      }
    });
  }

  app.use('/api', requireAuth);
  app.use('/api', meRoutes);
  app.use('/api', groupRoutes);
  app.use('/api', expenseRoutes);
  app.use('/api', settlementRoutes);

  // Web app (LAN testing): if the Expo web export exists at
  // mobile/dist, serve it from this same origin so phone + laptop
  // browsers can both open http://<host>:<port>/ and talk to the API
  // without any CORS/base-URL setup. Absent in cloud deployments
  // (dist/ is gitignored), where this is a no-op.
  const webDist = path.join(__dirname, '..', '..', 'mobile', 'dist');
  const webIndex = path.join(webDist, 'index.html');
  if (fs.existsSync(webIndex)) {
    app.use(express.static(webDist));
    app.get('*', (req, res, next) => {
      if (req.path.startsWith('/api') || req.path === '/health') return next();
      return res.sendFile(webIndex);
    });
  }

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err instanceof HttpError ? err.status : 500;
    const message = status === 500 ? 'Internal server error' : err.message;
    if (status === 500) console.error(err);
    return res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp };
