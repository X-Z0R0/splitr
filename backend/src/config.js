require('dotenv').config();

function assertConfig() {
  const missing = ['SUPABASE_URL', 'SUPABASE_ANON_KEY', 'SUPABASE_SERVICE_ROLE_KEY']
    .filter((name) => !process.env[name]);
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

module.exports = {
  assertConfig,
  get supabaseUrl() { return process.env.SUPABASE_URL; },
  get supabaseAnonKey() { return process.env.SUPABASE_ANON_KEY; },
  get supabaseServiceRoleKey() { return process.env.SUPABASE_SERVICE_ROLE_KEY; },
  get port() { return Number(process.env.PORT) || 3000; },
  get corsOrigin() { return process.env.CORS_ORIGIN || '*'; },
};
