import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DEFAULT_TASKS_DIR, loadTask, loadTasks, matchTask } from './loader.js'

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'cairn-eval-loader-'))
  for (const [id, extra] of [
    ['alpha', {}],
    ['beta', { language: 'python' }],
  ] as const) {
    const dir = join(root, id)
    mkdirSync(join(dir, 'repo'), { recursive: true })
    writeFileSync(
      join(dir, 'task.json'),
      JSON.stringify({
        id,
        title: id,
        prompt: 'fix it',
        language: extra.language ?? 'javascript',
        category: 'bug-fix',
        timeoutSec: 30,
        maxTurns: 5,
        check: { command: 'node --test' },
      }),
    )
  }
  return root
}

describe('eval task loader', () => {
  it('loads tasks and filters by a simple pattern', () => {
    const root = fixture()
    expect(loadTasks(root).map((task) => task.id)).toEqual(['alpha', 'beta'])
    expect(loadTasks(root, 'al*').map((task) => task.id)).toEqual(['alpha'])
    expect(loadTasks(root, 'alpha,beta').map((task) => task.id)).toEqual(['alpha', 'beta'])
    expect(matchTask('foo', undefined)).toBe(true)
    expect(matchTask('foo', 'bar')).toBe(false)
  })

  it('rejects a mismatched id or missing repo', () => {
    const root = fixture()
    const dir = join(root, 'alpha')
    writeFileSync(
      join(dir, 'task.json'),
      JSON.stringify({
        id: 'other',
        prompt: 'x',
        language: 'javascript',
        category: 'bug-fix',
        timeoutSec: 1,
        maxTurns: 1,
        check: { command: 'true' },
      }),
    )
    expect(() => loadTask(dir)).toThrow(/id must match/)
  })

  it('loads all repository eval tasks including go, rust, and java', () => {
    const tasks = loadTasks(DEFAULT_TASKS_DIR)
    const languages = new Set(tasks.map((task) => task.language))
    expect(languages.has('go')).toBe(true)
    expect(languages.has('rust')).toBe(true)
    expect(languages.has('java')).toBe(true)
    expect(tasks.length).toBeGreaterThanOrEqual(25)
  })
})
