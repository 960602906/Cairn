import test from 'node:test'
import assert from 'node:assert/strict'
import { sum } from './math.mjs'
import { total } from './app.mjs'

test('renamed export works', () => {
  assert.equal(sum(2, 3), 5)
  assert.equal(total([1, 2, 3]), 6)
})
