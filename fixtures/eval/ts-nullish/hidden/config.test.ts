import test from 'node:test'
import assert from 'node:assert/strict'
import { port } from './config.ts'

test('port', () => {
  assert.equal(port(undefined), '8080')
  assert.equal(port(''), '8080')
  assert.equal(port('3000'), '3000')
})
