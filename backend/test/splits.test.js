const test = require('node:test');
const assert = require('node:assert/strict');
const { computeSplits } = require('../src/lib/splits');

test('equal split distributes remainder cents deterministically', () => {
  const splits = computeSplits(100, ['c', 'a', 'b'], 'equal');
  assert.equal(splits.reduce((s, x) => s + x.share_cents, 0), 100);
  assert.deepEqual(splits.map((s) => s.share_cents), [34, 33, 33]);
  assert.deepEqual(splits.map((s) => s.user_id), ['c', 'a', 'b']);
});

test('equal split with 1 cent and 3 people', () => {
  const splits = computeSplits(1, ['a', 'b', 'c'], 'equal');
  assert.deepEqual(splits.map((s) => s.share_cents), [1, 0, 0]);
});

test('exact split accepts zero shares but must sum to amount', () => {
  const splits = computeSplits(5000, ['a', 'b', 'c'], 'exact', [5000, 0, 0]);
  assert.equal(splits.reduce((s, x) => s + x.share_cents, 0), 5000);
  assert.throws(() => computeSplits(5000, ['a', 'b'], 'exact', [3000, 1000]), /Exact shares total/);
});

test('percent split apportions cents exactly with largest remainder', () => {
  const splits = computeSplits(100, ['a', 'b', 'c'], 'percent', [33.33, 33.33, 33.34]);
  assert.equal(splits.reduce((s, x) => s + x.share_cents, 0), 100);
  assert.deepEqual(splits.map((s) => s.share_cents), [33, 33, 34]);
  assert.deepEqual(splits.map((s) => s.percent), [33.33, 33.33, 33.34]);
});

test('percent validation requires total of 100', () => {
  assert.throws(() => computeSplits(1000, ['a', 'b'], 'percent', [50, 40]), /must add up to 100/);
  assert.throws(() => computeSplits(1000, ['a', 'b'], 'percent', [101, -1]), /between 0 and 100/);
});

test('rejects duplicate participants and bad split types', () => {
  assert.throws(() => computeSplits(100, ['a', 'a'], 'equal'), /Duplicate/);
  assert.throws(() => computeSplits(100, ['a'], 'random'), /split_type/);
  assert.throws(() => computeSplits(0, ['a'], 'equal'), /positive/);
});
