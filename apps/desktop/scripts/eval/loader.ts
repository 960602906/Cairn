/** 评测任务加载（M11-04）：读取 `fixtures/eval/<task-id>/task.json`。 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { EvalTask } from './types.js'

export const DEFAULT_TASKS_DIR = resolve(import.meta.dirname, '../../../../fixtures/eval')

const CATEGORIES = new Set([
  'bug-fix',
  'refactor',
  'feature',
  'unfamiliar-code',
  'test-driven',
  'edit-matching',
  'large-file',
])

/** 简单通配：`*` 与 `?`，或逗号分隔的 id 列表。 */
export function matchTask(id: string, pattern: string | undefined): boolean {
  if (pattern === undefined || pattern.trim() === '') return true
  const parts = pattern
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
  if (parts.length === 0) return true
  return parts.some((part) => {
    const regex = new RegExp(
      `^${part
        .replace(/[.+^${}()|[\]\\]/g, '\\$&')
        .replaceAll('*', '.*')
        .replaceAll('?', '.')}$`,
    )
    return regex.test(id)
  })
}

export function loadTask(dir: string): EvalTask {
  const file = join(dir, 'task.json')
  const data = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
  const id = typeof data.id === 'string' ? data.id : ''
  if (id === '' || id !== basename(dir)) {
    throw new Error(`${file}: id must match the directory name`)
  }
  const repoDir = join(dir, 'repo')
  if (!existsSync(repoDir) || !statSync(repoDir).isDirectory()) {
    throw new Error(`${file}: repo/ is missing`)
  }
  const hidden = join(dir, 'hidden')
  const task: EvalTask = {
    id,
    title: String(data.title ?? id),
    prompt: String(data.prompt ?? ''),
    ...(typeof data.promptEn === 'string' ? { promptEn: data.promptEn } : {}),
    language: data.language as EvalTask['language'],
    category: String(data.category ?? 'other'),
    timeoutSec: Number(data.timeoutSec ?? 180),
    maxTurns: Number(data.maxTurns ?? 40),
    check: data.check as EvalTask['check'],
    repoDir,
    ...(existsSync(hidden) ? { hiddenDir: hidden } : {}),
  }
  if (!CATEGORIES.has(task.category)) throw new Error(`${file}: unknown category ${task.category}`)
  if (!['typescript', 'javascript', 'python', 'go', 'rust', 'java'].includes(task.language)) {
    throw new Error(`${file}: unsupported language ${task.language}`)
  }
  if (task.prompt.trim() === '') throw new Error(`${file}: prompt is empty`)
  if (task.check === undefined || typeof task.check.command !== 'string') {
    throw new Error(`${file}: check.command is required`)
  }
  if (!Number.isFinite(task.timeoutSec) || task.timeoutSec <= 0) {
    throw new Error(`${file}: timeoutSec must be positive`)
  }
  if (!Number.isFinite(task.maxTurns) || task.maxTurns <= 0) {
    throw new Error(`${file}: maxTurns must be positive`)
  }
  return task
}

export function loadTasks(tasksDir: string = DEFAULT_TASKS_DIR, pattern?: string): EvalTask[] {
  if (!existsSync(tasksDir)) return []
  return readdirSync(tasksDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(tasksDir, entry.name))
    .filter((dir) => existsSync(join(dir, 'task.json')))
    .map(loadTask)
    .filter((task) => matchTask(task.id, pattern))
    .sort((a, b) => a.id.localeCompare(b.id))
}
