import test from 'node:test'
import assert from 'node:assert/strict'
import { clamp } from './clamp.mjs'

test('clamps', () => {
  assert.equal(clamp(-1, 0, 10), 0)
  assert.equal(clamp(11, 0, 10), 10)
  assert.equal(clamp(0, 0, 10), 0)
  assert.equal(clamp(10, 0, 10), 10)
})
