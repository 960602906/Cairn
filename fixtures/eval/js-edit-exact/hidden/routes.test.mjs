import test from 'node:test'
import assert from 'node:assert/strict'
import { ok, health } from './routes.mjs'

test('handlers', () => {
  assert.equal(ok().status, 200)
  assert.equal(health().status, 204)
})
