import test from 'node:test'
import assert from 'node:assert/strict'
import { isEven } from './even.mjs'

test('negative even', () => {
  assert.equal(isEven(-2), true)
})
