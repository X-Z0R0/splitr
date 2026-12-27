const { createClient } = require('@supabase/supabase-js');
const config = require('./config');

// Server-side admin client. Used ONLY to validate the caller's JWT.
// All data reads/writes use the user-scoped client so Postgres RLS is enforced.
const admin = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function forUser(accessToken) {
  return createClient(config.supabaseUrl, config.supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

module.exports = { admin, forUser };
