const express = require('express');
const { unwrap, loadGroupContext, withMemberNames } = require('./helpers');
const { HttpError, NotFoundError, ValidationError } = require('../lib/errors');
const { assert, assertUuid, assertCurrency, assertText } = require('../lib/validate');
const { notifyGroupMembers } = require('../lib/liveSocket');

const router = express.Router();

async function assertGroupAccess(db, groupId) {
  assertUuid(groupId, 'group_id');
  const group = unwrap(
    await db.from('groups').select('id, created_by, name').eq('id', groupId).maybeSingle(),
    'Failed to load group',
  );
  if (!group) throw new NotFoundError('Group not found');
  return group;
}

async function addMemberByEmail(db, groupId, email) {
  assert(typeof email === 'string' && email.includes('@'), 'Valid email is required');
  const normalized = email.trim().toLowerCase();
  // Direct table reads are blocked by RLS until both users share a group,
  // so use a SECURITY DEFINER RPC for exact email lookup.
  const { data: matches, error: lookupError } = await db.rpc('lookup_profile_by_email', { p_email: normalized });
  if (lookupError) throw new HttpError(500, `Failed to look up user: ${lookupError.message}`);
  if (!matches || matches.length === 0) {
    throw new NotFoundError(`No Splitr account found for ${normalized}. Ask them to sign up and share an invite code instead.`);
  }
  const user = matches[0];
  const { error: addError } = await db.rpc('add_group_member', {
    p_group_id: groupId,
    p_user_id: user.id,
  });
  if (addError) throw new HttpError(400, addError.message);
  return user;
}

router.get('/groups', async (req, res, next) => {
  try {
    const rows = unwrap(
      await req.db.from('groups').select('*').order('created_at', { ascending: false }),
      'Failed to load groups',
    );
    const contexts = await Promise.all(rows.map((g) => loadGroupContext(req.db, g.id, req.user.id)));
    return res.json({
      groups: contexts.map((ctx) => ({
        ...ctx.group,
        member_count: ctx.members.length,
        members: ctx.members,
        your_balance_cents: ctx.your_balance_cents,
        total_spent_cents: ctx.total_spent_cents,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

router.post('/groups', async (req, res, next) => {
  try {
    const name = assertText(req.body.name, 'name', 80);
    const currency = assertCurrency(req.body.currency);
    const initialMembers = Array.isArray(req.body.initial_members) ? req.body.initial_members : [];

    const group = unwrap(await req.db.from('groups')
      .insert({ name, currency, created_by: req.user.id })
      .select('*').single(), 'Failed to create group');

    for (const email of initialMembers.slice(0, 20)) {
      try {
        await addMemberByEmail(req.db, group.id, email);
      } catch (err) {
        if (err instanceof NotFoundError) continue; // ignore unregistered emails
        throw err;
      }
    }

    const ctx = await loadGroupContext(req.db, group.id, req.user.id);
    return res.status(201).json(ctx);
  } catch (err) {
    return next(err);
  }
});

router.get('/groups/:id', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    return res.json({
      ...ctx,
      expenses: withMemberNames(ctx.expenses, ctx.members),
      settlements: withMemberNames(ctx.settlements, ctx.members),
    });
  } catch (err) {
    return next(err);
  }
});

router.patch('/groups/:id', async (req, res, next) => {
  try {
    await assertGroupAccess(req.db, req.params.id);
    const patch = {};
    if (req.body.name !== undefined) patch.name = assertText(req.body.name, 'name', 80);
    if (req.body.currency !== undefined) patch.currency = assertCurrency(req.body.currency);
    assert(Object.keys(patch).length > 0, 'Nothing to update');

    const group = unwrap(await req.db.from('groups').update(patch)
      .eq('id', req.params.id).select('*').maybeSingle(), 'Failed to update group');
    if (!group) throw new HttpError(403, 'Only the group creator can edit this group');
    return res.json({ group });
  } catch (err) {
    return next(err);
  }
});

router.delete('/groups/:id', async (req, res, next) => {
  try {
    const group = await assertGroupAccess(req.db, req.params.id);
    if (group.created_by !== req.user.id) {
      throw new HttpError(403, 'Only the group creator can delete this group');
    }
    const result = await req.db.from('groups').delete().eq('id', req.params.id);
    if (result.error) throw new HttpError(500, result.error.message);
    // supabase-js delete() returns data:null even on success, so existence
    // is established by assertGroupAccess above rather than the delete result.
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

router.post('/groups/:id/members', async (req, res, next) => {
  try {
    await assertGroupAccess(req.db, req.params.id);
    const user = await addMemberByEmail(req.db, req.params.id, req.body.email);
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    notifyGroupMembers(ctx.memberIds, {
      type: 'member_added',
      groupId: ctx.group.id,
      member: {
        id: user.id,
        user_id: user.id,
        display_name: user.display_name || user.user_metadata?.display_name || 'A member',
      },
      message: `${user.display_name || 'A new member'} joined ${ctx.group.name}`,
    }, user.id);
    return res.status(201).json({ member: user });
  } catch (err) {
    return next(err);
  }
});

router.delete('/groups/:id/members/:userId', async (req, res, next) => {
  try {
    const group = await assertGroupAccess(req.db, req.params.id);
    assertUuid(req.params.userId, 'user_id');
    if (group.created_by === req.params.userId) {
      throw new HttpError(409, 'The group creator cannot be removed; delete the group instead');
    }

    const ctx = await loadGroupContext(req.db, group.id, req.user.id);
    const balance = ctx.balances.find((b) => b.user_id === req.params.userId);
    if (balance && balance.net_cents !== 0) {
      throw new HttpError(409, 'Settle this member’s balance before removing them from the group');
    }

    const result = await req.db.from('group_members')
      .delete().eq('group_id', group.id).eq('user_id', req.params.userId);
    if (result.error) throw new HttpError(500, result.error.message);
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

router.get('/groups/:id/invites', async (req, res, next) => {
  try {
    await assertGroupAccess(req.db, req.params.id);
    const invites = unwrap(await req.db.from('group_invites').select('*')
      .eq('group_id', req.params.id).order('created_at', { ascending: false }), 'Failed to load invites');
    return res.json({ invites });
  } catch (err) {
    return next(err);
  }
});

router.post('/groups/:id/invites', async (req, res, next) => {
  try {
    const group = await assertGroupAccess(req.db, req.params.id);
    const maxUses = req.body.max_uses == null ? null : Number(req.body.max_uses);
    const days = req.body.expires_in_days == null ? 30 : Number(req.body.expires_in_days);
    assert(maxUses === null || (Number.isInteger(maxUses) && maxUses > 0 && maxUses <= 100), 'max_uses must be 1..100');
    assert(days >= 1 && days <= 365, 'expires_in_days must be 1..365');

    const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();
    const invite = unwrap(await req.db.from('group_invites').insert({
      group_id: group.id,
      created_by: req.user.id,
      max_uses: maxUses,
      expires_at: expiresAt,
    }).select('*').single(), 'Failed to create invite');
    return res.status(201).json({ invite });
  } catch (err) {
    return next(err);
  }
});

router.post(['/invites/join', '/invites/:code/join'], async (req, res, next) => {
  try {
    const code = String(req.body.code || req.params.code || '').trim();
    assert(code.length >= 4 && code.length <= 32, 'Invalid invite code');
    const { data: groupId, error } = await req.db.rpc('join_group_by_code', { p_code: code });
    if (error) throw new ValidationError(error.message);
    const ctx = await loadGroupContext(req.db, groupId, req.user.id);
    const displayName = req.user.user_metadata?.display_name || 'A new member';
    notifyGroupMembers(ctx.memberIds, {
      type: 'member_added',
      groupId: ctx.group.id,
      member: { id: req.user.id, user_id: req.user.id, display_name: displayName },
      message: `${displayName} joined ${ctx.group.name}`,
    }, req.user.id);
    return res.status(201).json(ctx);
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
