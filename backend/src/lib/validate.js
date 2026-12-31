const { ValidationError } = require('./errors');

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const CURRENCY_RE = /^[A-Z]{3}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function assert(condition, message) {
  if (!condition) throw new ValidationError(message);
}

function isUuid(value) {
  return typeof value === 'string' && UUID_RE.test(value);
}

function assertUuid(value, field = 'id') {
  assert(isUuid(value), `${field} must be a valid UUID`);
  return value;
}

/**
 * Convert a money amount (integer cents or decimal number/string) to integer cents.
 * Parses decimals as strings to avoid floating-point rounding errors.
 */
function parseCents(value, field = 'amount') {
  assert(value !== null && value !== undefined && value !== '', `${field} is required`);
  if (Number.isSafeInteger(value)) return value;
  if (typeof value === 'number') {
    assert(Number.isFinite(value), `${field} must be a finite number`);
    value = value.toFixed(2);
  }
  assert(typeof value === 'string' && /^-?\d+(\.\d{1,2})?$/.test(value.trim()), `${field} must be a valid amount`);
  const negative = value.trim().startsWith('-');
  const [whole, frac = ''] = value.trim().replace('-', '').split('.');
  const cents = Number(whole) * 100 + Number((frac + '00').slice(0, 2));
  assert(Number.isSafeInteger(cents), `${field} is too large`);
  return negative ? -cents : cents;
}

function assertPositiveCents(cents, field = 'amount') {
  assert(Number.isSafeInteger(cents) && cents > 0, `${field} must be greater than zero`);
  return cents;
}

function assertNonNegativeCents(cents, field = 'share') {
  assert(Number.isSafeInteger(cents) && cents >= 0, `${field} must be zero or greater`);
  return cents;
}

function assertCurrency(value) {
  const code = String(value || 'USD').toUpperCase();
  assert(CURRENCY_RE.test(code), 'currency must be a 3-letter ISO code');
  return code;
}

function assertDate(value) {
  if (value === undefined || value === null || value === '') {
    return new Date().toISOString().slice(0, 10);
  }
  assert(typeof value === 'string' && DATE_RE.test(value), 'expense_date must be YYYY-MM-DD');
  // Round-trip check: Date.parse silently normalizes impossible dates
  // (e.g. 2026-02-31 -> March 2), so validate the calendar date itself.
  const [year, month, day] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(year, month - 1, day));
  assert(
    dt.getUTCFullYear() === year && dt.getUTCMonth() === month - 1 && dt.getUTCDate() === day,
    'expense_date must be a valid calendar date',
  );
  return value;
}

function assertText(value, field, max = 140) {
  assert(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= max,
    `${field} must be between 1 and ${max} characters`);
  return value.trim();
}

module.exports = {
  assert,
  isUuid,
  assertUuid,
  parseCents,
  assertPositiveCents,
  assertNonNegativeCents,
  assertCurrency,
  assertDate,
  assertText,
};
