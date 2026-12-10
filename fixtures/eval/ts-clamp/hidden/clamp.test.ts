import test from 'node:test'
import assert from 'node:assert/strict'
import { clamp } from './clamp.ts'

test('clamp', () => {
  assert.equal(clamp(20, 0, 10), 10)
  assert.equal(clamp(-5, 0, 10), 0)
})
