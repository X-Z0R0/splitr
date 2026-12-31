const express = require('express');
const { unwrap, loadGroupContext, withMemberNames, EXPENSE_SELECT } = require('./helpers');
const { HttpError, NotFoundError } = require('../lib/errors');
const { assert, assertUuid, assertPositiveCents, parseCents, assertDate, assertText } = require('../lib/validate');
const { computeSplits, SPLIT_TYPES } = require('../lib/splits');
const { notifyGroupMembers } = require('../lib/liveSocket');

const router = express.Router();

function parseExpensePayload(body, ctx, userId) {
  const description = assertText(body.description, 'description', 140);
  const amountCents = assertPositiveCents(parseCents(body.amount_cents ?? body.amount, 'amount'));
  const paidBy = assertUuid(body.paid_by || userId, 'paid_by');
  assert(ctx.memberIds.includes(paidBy), 'Payer must be a group member');

  const category = assertText(body.category || 'general', 'category', 40);
  const expenseDate = assertDate(body.expense_date);

  let splitType = body.split_type || 'equal';
  let participants = body.participants;
  let values = body.values;

  // Convenience format: splits: [{ user_id, share_cents }]
  if (Array.isArray(body.splits) && body.splits.length) {
    splitType = body.split_type || 'exact';
    participants = body.splits.map((s) => s.user_id);
    values = body.splits.map((s) => s.share_cents);
  }

  assert(SPLIT_TYPES.includes(splitType), `split_type must be one of ${SPLIT_TYPES.join(', ')}`);
  if (!Array.isArray(participants) || participants.length === 0) {
    participants = ctx.memberIds; // default: split equally among all members
  }
  participants = participants.map((id) => assertUuid(id, 'participant'));
  for (const id of participants) {
    assert(ctx.memberIds.includes(id), 'Every participant must be a group member');
  }

  const splits = computeSplits(amountCents, participants, splitType, values);
  return { description, amountCents, paidBy, category, expenseDate, splitType, splits };
}

async function fetchExpense(db, expenseId, members) {
  const expense = unwrap(
    await db.from('expenses').select(EXPENSE_SELECT).eq('id', expenseId).maybeSingle(),
    'Failed to load expense',
  );
  if (!expense) throw new NotFoundError('Expense not found');
  return withMemberNames([expense], members)[0];
}

router.get('/groups/:id/expenses', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    return res.json({ expenses: withMemberNames(ctx.expenses, ctx.members) });
  } catch (err) {
    return next(err);
  }
});

router.post('/groups/:id/expenses', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    const p = parseExpensePayload(req.body, ctx, req.user.id);

    const { data: expenseId, error } = await req.db.rpc('create_expense', {
      p_group_id: ctx.group.id,
      p_description: p.description,
      p_amount_cents: p.amountCents,
      p_currency: ctx.group.currency,
      p_paid_by: p.paidBy,
      p_category: p.category,
      p_expense_date: p.expenseDate,
      p_split_type: p.splitType,
      p_splits: p.splits,
    });
    if (error) throw new HttpError(400, error.message);

    const expense = await fetchExpense(req.db, expenseId, ctx.members);
    const actorName = ctx.members.find((m) => m.user_id === req.user.id)?.display_name || 'Someone';
    notifyGroupMembers(ctx.memberIds, {
      type: 'expense_added',
      groupId: ctx.group.id,
      expenseId: expense.id,
      expense,
      actorId: req.user.id,
      message: `${actorName} added expense "${expense.description}" in ${ctx.group.name}`,
    }, req.user.id);

    return res.status(201).json({ expense });
  } catch (err) {
    return next(err);
  }
});

router.patch('/groups/:id/expenses/:expenseId', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    assertUuid(req.params.expenseId, 'expense_id');
    const existing = ctx.expenses.find((e) => e.id === req.params.expenseId);
    if (!existing) throw new NotFoundError('Expense not found');

    const newAmount = req.body.amount_cents ?? req.body.amount ?? existing.amount_cents;
    // Carry over the existing split values when the client does not send
    // new ones: percent splits reuse their percentages, exact splits keep
    // their shares (only valid when the total amount is unchanged).
    let values = req.body.values;
    if (values === undefined && (existing.split_type === 'percent' || existing.split_type === 'exact')) {
      if (existing.split_type === 'percent') {
        values = (existing.splits || []).map((s) => s.percent);
      } else if (parseCents(newAmount, 'amount') === existing.amount_cents) {
        values = (existing.splits || []).map((s) => s.share_cents);
      }
    }

    const merged = {
      description: req.body.description ?? existing.description,
      amount: newAmount,
      paid_by: req.body.paid_by ?? existing.paid_by,
      category: req.body.category ?? existing.category,
      expense_date: req.body.expense_date ?? existing.expense_date,
      split_type: req.body.split_type ?? existing.split_type,
      participants: req.body.participants ?? (existing.splits || []).map((s) => s.user_id),
      values,
    };
    const p = parseExpensePayload(merged, ctx, req.user.id);

    const { error } = await req.db.rpc('update_expense', {
      p_expense_id: existing.id,
      p_description: p.description,
      p_amount_cents: p.amountCents,
      p_paid_by: p.paidBy,
      p_category: p.category,
      p_expense_date: p.expenseDate,
      p_split_type: p.splitType,
      p_splits: p.splits,
    });
    if (error) throw new HttpError(400, error.message);

    const expense = await fetchExpense(req.db, existing.id, ctx.members);
    const actorName = ctx.members.find((m) => m.user_id === req.user.id)?.display_name || 'Someone';
    notifyGroupMembers(ctx.memberIds, {
      type: 'expense_updated',
      groupId: ctx.group.id,
      expenseId: expense.id,
      expense,
      message: `${actorName} updated expense "${expense.description}" in ${ctx.group.name}`,
    }, req.user.id);

    return res.json({ expense });
  } catch (err) {
    return next(err);
  }
});

router.delete('/groups/:id/expenses/:expenseId', async (req, res, next) => {
  try {
    const ctx = await loadGroupContext(req.db, req.params.id, req.user.id);
    assertUuid(req.params.expenseId, 'expense_id');
    const existing = ctx.expenses.find((e) => e.id === req.params.expenseId);
    if (!existing) {
      throw new NotFoundError('Expense not found');
    }
    const result = await req.db.from('expenses').delete().eq('id', req.params.expenseId);
    if (result.error) throw new HttpError(500, result.error.message);
    const actorName = ctx.members.find((m) => m.user_id === req.user.id)?.display_name || 'Someone';
    notifyGroupMembers(ctx.memberIds, {
      type: 'expense_deleted',
      groupId: ctx.group.id,
      expenseId: existing.id,
      message: `${actorName} removed expense "${existing.description}" from ${ctx.group.name}`,
    }, req.user.id);
    return res.status(204).send();
  } catch (err) {
    return next(err);
  }
});

module.exports = router;
