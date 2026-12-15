import assert from 'node:assert/strict'
import test from 'node:test'
import { createMetricsConfig, createStatusConfig } from './handlers.ts'

test('updates only metrics timeoutMs to 10000', () => {
  assert.equal(createStatusConfig().timeoutMs, 5000)
  assert.equal(createMetricsConfig().timeoutMs, 10000)
})
