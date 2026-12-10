import test from 'node:test'
import assert from 'node:assert/strict'
import { stage, run } from './pipeline.mjs'

test('retries three times', async () => {
  let calls = 0
  const flaky = stage('flaky', async (value) => {
    calls++
    if (calls < 4) throw new Error('flaky')
    return value + 1
  })
  assert.equal(await run([flaky], 0), 1)
  assert.equal(calls, 4)
})
