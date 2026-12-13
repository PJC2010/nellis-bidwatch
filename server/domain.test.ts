import test from 'node:test';
import assert from 'node:assert/strict';
import { allInCost, maxBidForCap, money } from './domain.js';

test('fees and tax use conservative rounding in cents', () => {
  assert.equal(allInCost(10000, 825), 12449);
  assert.equal(allInCost(101, 1), 118);
});

test('caps hold at fractional tax and dollar boundaries', () => {
  for (const tax of [0, 1, 725, 825, 837, 1025, 3000]) {
    for (const cap of [1, 99, 115, 116, 12448, 12449, 12450, 50000, 99_999_999]) {
      const max = maxBidForCap(cap, tax);
      assert.equal(max % 100, 0);
      assert.ok(allInCost(max, tax) <= cap);
      assert.ok(allInCost(max + 100, tax) > cap);
    }
  }
});

test('money validation rejects fractional, negative, string and overflowing values', () => {
  for (const value of [0, -1, 1.5, '100', Infinity, Number.MAX_SAFE_INTEGER, null, undefined]) assert.throws(() => money(value));
  assert.equal(money(1), 1);
  assert.equal(money(0, 'Amount', true), 0);
});
