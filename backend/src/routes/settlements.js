const express = require('express');
const { unwrap, loadGroupContext, withMemberNames } = require('./helpers');
const { HttpError, NotFoundError } = require('../lib/errors');
const { assert, assertUuid, assertPositiveCents, parseCents } = require('../lib/validate');
const { notifyGroupMembers } = require('../lib/liveSocket');

const router = express.Router();

router.get('/groups/:id/settlements', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    return res.json({ settlements: withMemberNames(ctx.settlements, ctx.members) });
  } catch (err) {
    return next(err);
  }
});

// Record a payment. Settlements recorded by the giver (from_user) stay
// PENDING until the receiver verifies them; payments recorded by the
// receiver (to_user) are confirmed immediately.
router.post('/groups/:id/settlements', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    const amountCents = assertPositiveCents(parseCents(req.body.amount_cents ?? req.body.amount, 'amount'));
    const fromUser = assertUuid(req.body.from_user, 'from_user');
    const toUser = assertUuid(req.body.to_user, 'to_user');
    assert(fromUser !== toUser, 'from_user and to_user must be different');
    assert(ctx.memberIds.includes(fromUser) && ctx.memberIds.includes(toUser), 'Both users must be group members');

    const note = req.body.note == null ? null : String(req.body.note).trim().slice(0, 140) || null;
    const status = req.user.id === toUser ? 'confirmed' : 'pending';

    // Duplicate guard: the same pending payment must not be recorded twice.
    if (status === 'pending' && ctx.settlements.some((s) =>
      s.status === 'pending' && s.from_user === fromUser && s.to_user === toUser && s.amount_cents === amountCents
    )) {
      throw new HttpError(409, 'An identical pending settlement already exists for this amount');
    }

    const settlement = unwrap(await req.db.from('settlements').insert({
      group_id: ctx.group.id,
      from_user: fromUser,
      to_user: toUser,
      amount_cents: amountCents,
      note,
      status,
      created_by: req.user.id,
    }).select('*').single(), 'Failed to record settlement');

    const memberName = (id) => ctx.members.find((m) => m.user_id === id)?.display_name || 'A member';
    const event = status === 'pending'
      ? {
          type: 'settlement_pending',
          groupId: ctx.group.id,
          settlementId: settlement.id,
          message: `${memberName(fromUser)} recorded paying ${memberName(toUser)} — ${ctx.group.name}. ${memberName(toUser)} needs to verify.`,
        }
      : {
          type: 'settlement_added',
          groupId: ctx.group.id,
          settlementId: settlement.id,
          message: `${memberName(req.user.id)} recorded a payment of ${memberName(fromUser)} → ${memberName(toUser)} in ${ctx.group.name}`,
        };
    notifyGroupMembers(ctx.memberIds, event, req.user.id);

    return res.status(201).json({ settlement: withMemberNames([settlement], ctx.members)[0] });
  } catch (err) {
    return next(err);
  }
});

// The receiver confirms or rejects a pending settlement.
router.post('/groups/:id/settlements/:settlementId/respond', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    const settlementId = assertUuid(req.params.settlementId, 'settlement_id');
    const existing = ctx.settlements.find((s) => s.id === settlementId);
    if (!existing) throw new NotFoundError('Settlement not found');
    assert(['confirm', 'reject'].includes(req.body.action), 'action must be confirm or reject');

    const { data: settlement, error } = await req.db.rpc('respond_to_settlement', {
      p_settlement_id: settlementId,
      p_action: req.body.action,
    });
    if (error) throw new HttpError(400, error.message);

    const confirmed = req.body.action === 'confirm';
    const memberName = (id) => ctx.members.find((m) => m.user_id === id)?.display_name || 'A member';
    notifyGroupMembers(ctx.memberIds, {
      type: confirmed ? 'settlement_confirmed' : 'settlement_rejected',
      groupId: ctx.group.id,
      settlementId: settlement.id,
      message: confirmed
        ? `${memberName(req.user.id)} verified ${memberName(existing.from_user)}'s payment of ${memberName(existing.to_user)} in ${ctx.group.name}`
        : `${memberName(req.user.id)} rejected a pending payment in ${ctx.group.name}`,
    }, req.user.id);

    return res.json({ settlement: withMemberNames([settlement], ctx.members)[0] });
  } catch (err) {
    return next(err);
  }
});

router.delete('/groups/:id/settlements/:settlementId', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    const settlementId = assertUuid(req.params.settlementId, 'settlement_id');
    if (!ctx.settlements.some((s) => s.id === settlementId)) {
      throw new NotFoundError('Settlement not found');
    }
    const result = await req.db.from('settlements').delete().eq('id', settlementId);
    if (result.error) throw new HttpError(500, result.error.message);
    notifyGroupMembers(ctx.memberIds, {
      type: 'settlement_deleted',
      groupId: ctx.group.id,
      settlementId,
      message: `A payment was removed from ${ctx.group.name}`,
    }, req.user.id);
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
