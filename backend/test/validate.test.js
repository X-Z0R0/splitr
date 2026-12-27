const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isUuid, parseCents, assertPositiveCents, assertCurrency, assertDate,
} = require('../src/lib/validate');

test('parseCents handles integers and decimal strings safely', () => {
  assert.equal(parseCents(1250), 1250);
  assert.equal(parseCents('12.50'), 1250);
  assert.equal(parseCents('0.07'), 7);
  assert.equal(parseCents(19.99), 1999);
  assert.equal(parseCents('100'), 10000);
  assert.throws(() => parseCents('abc'), /valid amount/);
  assert.throws(() => parseCents('1.234'), /valid amount/);
  assert.throws(() => assertPositiveCents(0), /greater than zero/);
});

test('uuid, currency and date validation', () => {
  assert.equal(isUuid('11111111-1111-4111-8111-111111111111'), true);
  assert.equal(isUuid('not-a-uuid'), false);
  assert.equal(assertCurrency('usd'), 'USD');
  assert.throws(() => assertCurrency('US'), /3-letter/);
  assert.equal(assertDate('2026-12-27'), '2026-12-27');
  assert.throws(() => assertDate('27-12-2026'), /YYYY-MM-DD/);
});
