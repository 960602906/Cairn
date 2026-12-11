import { describe, expect, it } from 'vitest'
import { buildReport, compareReports, markdownReport, summarize } from './report.js'
import type { TaskRunResult } from './types.js'

const run = (taskId: string, passed: boolean, durationMs = 10): TaskRunResult => ({
  taskId,
  title: taskId,
  language: 'javascript',
  category: 'bug-fix',
  repetition: 1,
  passed,
  durationMs,
  turns: 2,
  toolCalls: { read_file: 1 },
  editFileFailures: [],
  inputTokens: 10,
  outputTokens: 5,
  diff: '',
  checkCommand: 'node --test',
  checkOutput: '',
})

describe('eval report', () => {
  it('summarizes pass rates and medians', () => {
    const summary = summarize([run('a', true, 10), run('a', false, 30), run('b', true, 20)])
    expect(summary).toEqual([
      {
        taskId: 'a',
        title: 'a',
        category: 'bug-fix',
        runs: 2,
        passed: 1,
        passRate: 0.5,
        medianDurationMs: 20,
        inputTokens: 20,
        outputTokens: 10,
      },
      {
        taskId: 'b',
        title: 'b',
        category: 'bug-fix',
        runs: 1,
        passed: 1,
        passRate: 1,
        medianDurationMs: 20,
        inputTokens: 10,
        outputTokens: 5,
      },
    ])
  })

  it('compares newly passing and failing tasks', () => {
    const before = buildReport({
      model: 'm',
      runtime: 'fake',
      repeats: 1,
      results: [run('a', false), run('b', true)],
    })
    const after = buildReport({
      model: 'm',
      runtime: 'fake',
      repeats: 1,
      results: [run('a', true), run('b', false)],
    })
    expect(compareReports(before, after)).toMatchObject({
      newlyPassing: ['a'],
      newlyFailing: ['b'],
    })
  })

  it('renders a markdown table and failure details', () => {
    const report = buildReport({
      model: 'm',
      runtime: 'fake',
      repeats: 1,
      results: [{ ...run('a', false), checkOutput: 'boom', error: 'check failed' }],
    })
    const text = markdownReport(report)
    expect(text).toContain('| a | bug-fix | 0/1 | 0% |')
    expect(text).toContain('boom')
    expect(text).toContain('check failed')
  })
})
