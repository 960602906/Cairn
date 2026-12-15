import assert from 'node:assert/strict'
import test from 'node:test'
import { BoundedStore } from './index.mjs'

test('purges expired entries before evicting live ones', () => {
  let t = 1000
  const cache = new BoundedStore(2, () => t)
  cache.set('a', 1, 100)
  t = 1050
  cache.set('b', 2, 500)
  t = 1150 // 'a' is now expired, 'b' is still alive
  cache.set('c', 3, 500)
  assert.equal(cache.get('b'), 2)
  assert.equal(cache.get('c'), 3)
})
