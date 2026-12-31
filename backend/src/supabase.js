const config = require('./config');

let admin;
let forUser;
let localDb = null;

if (config.isLocal) {
  // Hotspot/offline mode: JSON-file database on the host device.
  const { LocalDb } = require('./lib/localDb');
  localDb = new LocalDb(config.localDbPath);

  admin = {
    auth: {
      // Same shape as supabase admin.auth.getUser()
      getUser: (token) => localDb.userForToken(token),
    },
    localCreateUser: (input) => localDb.localCreateUser(input),
  };
  forUser = (token) => localDb.clientForToken(token); // null for unknown tokens
} else {
  // Server-side admin client. Used ONLY to validate the caller's JWT.
  // All data reads/writes use the user-scoped client so Postgres RLS is enforced.
  const { createClient } = require('@supabase/supabase-js');
  admin = createClient(config.supabaseUrl, config.supabaseServiceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  forUser = (accessToken) => createClient(config.supabaseUrl, config.supabaseAnonKey, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

module.exports = { admin, forUser, localDb };
