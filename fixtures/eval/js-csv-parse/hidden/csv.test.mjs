import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCsv } from './csv.mjs'

test('parseCsv', () => {
  assert.deepEqual(parseCsv('a, b\n\nc ,d\n'), [
    ['a', 'b'],
    ['c', 'd'],
  ])
})
