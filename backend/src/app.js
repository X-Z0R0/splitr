const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const config = require('./config');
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

  app.get('/health', (req, res) => res.json({ ok: true, service: 'splitr-api' }));

  app.use('/api', requireAuth);
  app.use('/api', meRoutes);
  app.use('/api', groupRoutes);
  app.use('/api', expenseRoutes);
  app.use('/api', settlementRoutes);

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
