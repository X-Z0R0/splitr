const express = require('express');
const { unwrap } = require('./helpers');
const { assertText } = require('../lib/validate');

const router = express.Router();

function displayNameFromUser(user) {
  return (
    (user.user_metadata && user.user_metadata.display_name) ||
    (user.email && user.email.split('@')[0]) ||
    'Member'
  ).slice(0, 60);
}

router.get('/me', async (req, res, next) => {
  try {
    const { data: profile, error } = await req.db
      .from('profiles').select('*').eq('id', req.user.id).maybeSingle();
    if (error) return next(error);
    if (profile) return res.json({ profile });

    // Self-heal if the auth trigger did not create a profile (e.g. user existed before migration).
    const created = unwrap(await req.db.from('profiles').insert({
      id: req.user.id,
      display_name: displayNameFromUser(req.user),
      email: req.user.email || '',
    }).select('*').single(), 'Failed to create profile');
    return res.json({ profile: created });
  } catch (err) {
    return next(err);
  }
});

router.patch('/me', async (req, res, next) => {
  try {
    const displayName = assertText(req.body.display_name, 'display_name', 60);
    const profile = unwrap(await req.db
      .from('profiles').update({ display_name: displayName }).eq('id', req.user.id)
      .select('*').single(), 'Failed to update profile');
    return res.json({ profile });
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
