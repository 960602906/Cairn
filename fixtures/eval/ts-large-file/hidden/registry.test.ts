import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveDiscount, sumBaseItems } from './registry.ts'

test('applies 10% discount when amount is 100 or greater', () => {
  assert.equal(resolveDiscount(100), 90)
  assert.equal(resolveDiscount(200), 180)
  assert.equal(resolveDiscount(99), 99)
  assert.equal(sumBaseItems([1, 2, 3]), 6)
})
