import test from 'node:test'
import assert from 'node:assert/strict'
import { TARGET, filler0 } from './large.mjs'

test('target', () => {
  assert.equal(TARGET, 42)
  assert.equal(filler0, 0)
})
