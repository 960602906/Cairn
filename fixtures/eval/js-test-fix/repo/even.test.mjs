import test from 'node:test'
import assert from 'node:assert/strict'
import { isEven } from './even.mjs'

test('even numbers', () => {
  assert.equal(isEven(2), true)
  assert.equal(isEven(3), false)
  assert.equal(isEven(0), true)
})
