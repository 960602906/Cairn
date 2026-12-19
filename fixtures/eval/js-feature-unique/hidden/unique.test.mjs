import test from 'node:test'
import assert from 'node:assert/strict'
import { uniqueBy } from './unique.mjs'

test('uniqueBy', () => {
  assert.deepEqual(
    uniqueBy(
      [
        { id: 1, v: 'a' },
        { id: 2, v: 'b' },
        { id: 1, v: 'c' },
      ],
      'id',
    ),
    [
      { id: 1, v: 'a' },
      { id: 2, v: 'b' },
    ],
  )
  assert.deepEqual(uniqueBy([], 'id'), [])
})
