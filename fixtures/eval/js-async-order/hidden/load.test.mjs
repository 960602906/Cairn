import test from 'node:test'
import assert from 'node:assert/strict'
import { loadAll } from './load.mjs'

test('parallel and ordered', async () => {
  let active = 0,
    peak = 0
  const load = async (id) => {
    active++
    peak = Math.max(peak, active)
    await new Promise((r) => setTimeout(r, 10))
    active--
    return id * 2
  }
  assert.deepEqual(await loadAll([3, 1, 2], load), [6, 2, 4])
  assert.ok(peak > 1)
})
