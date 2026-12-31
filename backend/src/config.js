const path = require('node:path');
require('dotenv').config();

const mode = (process.env.SPLITR_MODE || 'cloud').toLowerCase();

function assertConfig() {
  if (mode === 'local') return; // local (hotspot) mode needs no Supabase keys
  const missing = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']
    .filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

module.exports = {
  assertConfig,
  get mode() { return mode; },
  get isLocal() { return mode === 'local'; },
  get localDbPath() {
    return process.env.SPLITR_LOCAL_DB_PATH
      || path.join(__dirname, '..', 'data', 'splitr-local.json');
  },
  get supabaseUrl() { return process.env.SUPABASE_URL; },
  get supabaseAnonKey() { return process.env.SUPABASE_ANON_KEY; },
  get supabaseServiceRoleKey() { return process.env.SUPABASE_SERVICE_ROLE_KEY; },
  get port() { return Number(process.env.PORT) || 3000; },
  get corsOrigin() { return process.env.CORS_ORIGIN || '*'; },
};
