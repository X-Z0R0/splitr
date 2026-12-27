const express = require('express');
const { unwrap, loadGroupContext, withMemberNames } = require('./helpers');
const { HttpError, NotFoundError } = require('../lib/errors');
const { assert, assertUuid, assertPositiveCents, parseCents } = require('../lib/validate');

const router = express.Router();

router.get('/groups/:id/settlements', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    return res.json({ settlements: withMemberNames(ctx.settlements, ctx.members) });
  } catch (err) {
    return next(err);
  }
});

router.post('/groups/:id/settlements', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    const amountCents = assertPositiveCents(parseCents(req.body.amount_cents ?? req.body.amount, 'amount'));
    const fromUser = assertUuid(req.body.from_user, 'from_user');
    const toUser = assertUuid(req.body.to_user, 'to_user');
    assert(fromUser !== toUser, 'from_user and to_user must be different');
    assert(ctx.memberIds.includes(fromUser) && ctx.memberIds.includes(toUser), 'Both users must be group members');

    const note = req.body.note == null ? null : String(req.body.note).trim().slice(0, 140) || null;
    const settlement = unwrap(await req.db.from('settlements').insert({
      group_id: ctx.group.id,
      from_user: fromUser,
      to_user: toUser,
      amount_cents: amountCents,
      note,
      created_by: req.user.id,
    }).select('*').single(), 'Failed to record settlement');

    return res.status(201).json({ settlement: withMemberNames([settlement], ctx.members)[0] });
  } catch (err) {
    return next(err);
  }
});

router.delete('/groups/:id/settlements/:settlementId', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    assertUuid(req.params.settlementId, 'settlement_id');
    if (!ctx.settlements.some((s) => s.id === req.params.settlementId)) {
      throw new NotFoundError('Settlement not found');
    }
    const result = await req.db.from('settlements').delete().eq('id', req.params.settlementId);
    if (result.error) throw new HttpError(500, result.error.message);
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
