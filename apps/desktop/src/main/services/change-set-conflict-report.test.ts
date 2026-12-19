import { describe, expect, it } from 'vitest'
import { SESSION_MESSAGE_CONTENT_MAX, SESSION_MESSAGE_TITLE_MAX } from '@cairn/protocol'
import { CONFLICT_REPORT_MAX_PATHS, buildConflictReport } from './change-set-conflict-report.js'

describe('buildConflictReport', () => {
  it('names the change set, conflicted paths and the continue-merge steps', () => {
    const report = buildConflictReport({
      changeSetId: 'cs-1',
      childRunId: 'child-1',
      paths: ['src/a.ts'],
      target: 'main',
    })
    expect(report.title).toBe('Merge conflict in 1 file: src/a.ts')
    expect(report.content).toContain('Merging change set cs-1 (run child-1)')
    expect(report.content).toContain('Conflicted files (1):')
    expect(report.content).toContain('- src/a.ts')
    expect(report.content).toContain('read_main_file')
    expect(report.content).toContain('new change set')
    expect(report.content).toContain('continue merge')
    expect(report.content).toContain('keep-main or manual')
    expect(report.content).not.toContain('take-child')
    // 指令放在路径列表之前，超长路径折叠时不会被截掉。
    expect(report.content.indexOf('What to do:')).toBeLessThan(
      report.content.indexOf('Conflicted files'),
    )
  })

  it('explains a changed-again rejection when the main workspace moved after a read', () => {
    const report = buildConflictReport({
      changeSetId: 'cs-again',
      childRunId: 'child-again',
      paths: ['src/a.ts'],
      target: 'main',
      reason: 'changed_again',
    })
    expect(report.content).toContain('Continuing change set cs-again (run child-again) was refused')
    expect(report.content).toContain('changed again after it was read')
    expect(report.content).toContain('stay in conflict')
    expect(report.content).toContain('continue merge')
    expect(report.content).not.toContain('take-child')
  })

  it('points worktree-source conflicts at read_file instead of read_main_file', () => {
    const report = buildConflictReport({
      changeSetId: 'cs-w',
      childRunId: 'child-w',
      paths: ['src/a.ts'],
      target: 'workspace',
    })
    expect(report.content).toContain('session workspace')
    expect(report.content).toContain('read_file')
    expect(report.content).not.toContain('read_main_file')
  })

  it('summarises extra paths in the title and folds long lists', () => {
    const paths = Array.from({ length: CONFLICT_REPORT_MAX_PATHS + 5 }, (_, i) => `src/f${i}.ts`)
    const report = buildConflictReport({
      changeSetId: 'cs-2',
      childRunId: 'child-2',
      paths,
      target: 'main',
    })
    expect(report.title).toBe(
      'Merge conflict in 25 files: src/f0.ts, src/f1.ts, src/f2.ts (+22 more)',
    )
    expect(report.content).toContain('Conflicted files (25):')
    expect(report.content).toContain('- src/f19.ts')
    expect(report.content).not.toContain('- src/f20.ts')
    expect(report.content).toContain('… and 5 more')
  })

  it('caps paths by the byte budget and keeps the instructions', () => {
    const long = 'nested/'.repeat(300) + 'file.ts'
    const report = buildConflictReport({
      changeSetId: 'cs-3',
      childRunId: 'child-3',
      paths: [long, long, long],
      target: 'main',
    })
    expect(report.content).toContain('… and 2 more')
    expect(report.content).toContain('new change set')
    expect(report.content).toContain('continue merge')
  })

  it('keeps the title and content within protocol limits', () => {
    const veryLong = 'x'.repeat(500)
    const report = buildConflictReport({
      changeSetId: 'cs-4',
      childRunId: 'child-4',
      paths: [veryLong, veryLong, veryLong, veryLong],
      target: 'main',
    })
    expect(report.title.length).toBeLessThanOrEqual(SESSION_MESSAGE_TITLE_MAX)
    expect(report.content.length).toBeLessThanOrEqual(SESSION_MESSAGE_CONTENT_MAX)
  })
})
