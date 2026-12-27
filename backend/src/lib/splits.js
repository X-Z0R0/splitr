const { ValidationError } = require('./errors');
const { assert, assertNonNegativeCents } = require('./validate');

const SPLIT_TYPES = ['equal', 'exact', 'percent'];

/**
 * Largest-remainder apportionment of integer cents by integer basis points
 * (1% = 100 bps, total must be 10000 bps). Guarantees exact cent totals.
 */
function apportionByBps(amountCents, bpsList) {
  const exact = bpsList.map((bps) => (amountCents * bps) / 10000);
  const floors = exact.map(Math.floor);
  let remaining = amountCents - floors.reduce((a, b) => a + b, 0);

  const order = exact
    .map((value, index) => ({ index, remainder: value - floors[index] }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);

  for (let i = 0; i < remaining; i += 1) {
    floors[order[i % order.length].index] += 1;
  }
  return floors;
}

/**
 * Compute integer-cent shares for an expense.
 *
 * @param {number} amountCents positive integer cents
 * @param {string[]} participants unique user IDs
 * @param {'equal'|'exact'|'percent'} splitType
 * @param {number[]} [values] cent amounts (exact) or percentages (percent)
 * @returns {Array<{user_id: string, share_cents: number, percent: number|null}>}
 */
function computeSplits(amountCents, participants, splitType = 'equal', values) {
  assert(Array.isArray(participants) && participants.length > 0, 'At least one participant is required');
  assert(SPLIT_TYPES.includes(splitType), `split_type must be one of ${SPLIT_TYPES.join(', ')}`);
  assert(Number.isSafeInteger(amountCents) && amountCents > 0, 'amount_cents must be positive');

  const unique = [...new Set(participants)];
  assert(unique.length === participants.length, 'Duplicate participants are not allowed');

  if (splitType === 'equal') {
    const base = Math.floor(amountCents / unique.length);
    const extra = amountCents - base * unique.length;
    return unique.map((userId, i) => ({
      user_id: userId,
      share_cents: base + (i < extra ? 1 : 0),
      percent: null,
    }));
  }

  assert(Array.isArray(values) && values.length === participants.length,
    `${splitType} split requires one value per participant`);

  if (splitType === 'exact') {
    const shares = values.map((v) => assertNonNegativeCents(v, 'exact share'));
    const total = shares.reduce((a, b) => a + b, 0);
    if (total !== amountCents) {
      throw new ValidationError(`Exact shares total ${total} cents but expense is ${amountCents} cents`);
    }
    return unique.map((userId, i) => ({ user_id: userId, share_cents: shares[i], percent: null }));
  }

  // percent: values may have up to 2 decimal places; work in basis points.
  const bps = values.map((v) => {
    assert(typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100,
      'Each percentage must be between 0 and 100');
    const rounded = Math.round(v * 100);
    assert(Math.abs(v * 100 - rounded) < 1e-6, 'Percentages support at most 2 decimal places');
    return rounded;
  });
  const totalBps = bps.reduce((a, b) => a + b, 0);
  if (totalBps !== 10000) {
    throw new ValidationError('Percentages must add up to 100');
  }

  const shares = apportionByBps(amountCents, bps);
  return unique.map((userId, i) => ({
    user_id: userId,
    share_cents: shares[i],
    percent: bps[i] / 100,
  }));
}

module.exports = { computeSplits, apportionByBps, SPLIT_TYPES };
