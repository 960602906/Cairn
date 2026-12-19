import test from 'node:test'
import assert from 'node:assert/strict'
import { parseArgs } from './args.mjs'

test('parseArgs', () => {
  assert.deepEqual(parseArgs(['--name', 'cairn', '--verbose']), { name: 'cairn', verbose: true })
  assert.deepEqual(parseArgs([]), {})
})
