import test from 'node:test'
import assert from 'node:assert/strict'
import { formatIso } from './index.ts'

test('formatIso', () => {
  assert.equal(formatIso(new Date('2026-01-02T03:04:05.000Z')), '2026-01-02T03:04:05.000Z')
})
