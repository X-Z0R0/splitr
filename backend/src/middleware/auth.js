const { admin, forUser } = require('../supabase');
const { HttpError } = require('../lib/errors');

async function requireAuth(req, res, next) {
  try {
    const match = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '');
    if (!match) throw new HttpError(401, 'Missing bearer token');

    const token = match[1];
    const { data, error } = await admin.auth.getUser(token);
    if (error || !data?.user) throw new HttpError(401, 'Invalid or expired session');

    req.user = data.user;
    // Every database call uses this user-scoped client so Supabase RLS applies.
    // (In local/hotspot mode the client is bound to the JSON-file DB; null means the token is unknown.)
    req.db = forUser(token);
    if (!req.db) throw new HttpError(401, 'Invalid or expired session');
    return next();
  } catch (err) {
    return next(err);
  }
}

module.exports = { requireAuth };
