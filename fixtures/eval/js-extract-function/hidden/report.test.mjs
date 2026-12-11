import test from 'node:test'
import assert from 'node:assert/strict'
import { formatLine, reportOk, reportFail } from './report.mjs'

test('formatLine', () => {
  assert.equal(formatLine('OK', 'build'), '[OK] build')
  assert.equal(reportOk('build'), '[OK] build')
  assert.equal(reportFail('build'), '[FAIL] build')
})
