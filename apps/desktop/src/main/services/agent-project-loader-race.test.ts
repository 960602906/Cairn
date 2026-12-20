import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { formatAgentMarkdown } from './agent-markdown.js'

const fsRace = vi.hoisted(() => ({
  throwLstat: false,
  throwRealpath: false,
  throwWorkspaceRealpath: false,
  throwDirLstat: false,
  throwDirRealpath: false,
  workspacePath: '',
  outsidePath: '',
}))

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal()
  const mod = actual as Record<string, (...args: unknown[]) => unknown>
  const agentsSuffix = /[\\/]\.cairn[\\/]agents$/
  return {
    ...mod,
    lstatSync: (...args: unknown[]) => {
      const target = String(args[0])
      if (fsRace.throwLstat && target.endsWith('boom.md')) throw new Error('ENOENT race')
      if (fsRace.throwDirLstat && agentsSuffix.test(target)) throw new Error('ENOENT race')
      return mod.lstatSync!(...args)
    },
    realpathSync: (...args: unknown[]) => {
      const target = String(args[0])
      if (fsRace.throwRealpath && target.endsWith('vanish.md')) {
        throw new Error('ENOENT race')
      }
      if (fsRace.throwWorkspaceRealpath && target === fsRace.workspacePath) {
        throw new Error('ENOENT race')
      }
      if (fsRace.throwDirRealpath && agentsSuffix.test(target)) {
        throw new Error('ENOENT race')
      }
      if (fsRace.outsidePath !== '' && target.endsWith('outside.md')) return fsRace.outsidePath
      return mod.realpathSync!(...args)
    },
  }
})

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-agent-race-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  fsRace.throwLstat = false
  fsRace.throwRealpath = false
  fsRace.throwWorkspaceRealpath = false
  fsRace.throwDirLstat = false
  fsRace.throwDirRealpath = false
  fsRace.workspacePath = ''
  fsRace.outsidePath = ''
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const markdown = formatAgentMarkdown({
  name: { 'en-US': 'Reviewer' },
  description: { 'en-US': 'Reviews' },
  instructions: 'Review.',
  model: { mode: 'inherit' },
  tools: { allow: ['read'] },
  skills: { allow: ['*'] },
  permissions: 'read-only',
  limits: {},
  context: { includeProjectInstructions: true, compaction: 'auto' },
  memory: { scopes: ['session'], write: 'never' },
})

async function makeWorkspace(files: readonly string[]) {
  const dir = tempDir()
  const agents = path.join(dir, '.cairn', 'agents')
  mkdirSync(agents, { recursive: true })
  for (const name of files) writeFileSync(path.join(agents, name), markdown)
  const storage = createMemoryStorage({ now: () => 1_000 })
  storage.projects.create({ projectId: 'p1', name: 'Demo', path: dir })
  storage.sessions.create({
    sessionId: 's1',
    projectId: 'p1',
    workspacePath: dir,
    title: 'S',
  })
  const { createProjectAgentLoader } = await import('./agent-project-loader.js')
  const loader = createProjectAgentLoader({
    storage,
    workspaceTrust: { isTrusted: () => true, configStatus: () => ({}) as never },
  })
  return { dir, storage, loader }
}

describe('agent-project-loader：文件系统竞态（M13-05）', () => {
  it('skips entries that disappear or cannot be resolved during scan', async () => {
    const { loader } = await makeWorkspace(['boom.md', 'vanish.md', 'ok.md'])
    fsRace.throwLstat = true
    fsRace.throwRealpath = true
    expect(loader.listForSession('s1').map((entry) => entry.slug)).toEqual(['ok'])
  })

  it('returns empty when workspace, directory or realpath cannot be resolved', async () => {
    const workspaceFailure = await makeWorkspace(['ok.md'])
    fsRace.workspacePath = workspaceFailure.dir
    fsRace.throwWorkspaceRealpath = true
    expect(workspaceFailure.loader.listForSession('s1')).toEqual([])
    fsRace.throwWorkspaceRealpath = false

    const dirLstatFailure = await makeWorkspace(['ok.md'])
    fsRace.throwDirLstat = true
    expect(dirLstatFailure.loader.listForSession('s1')).toEqual([])
    fsRace.throwDirLstat = false

    const dirRealpathFailure = await makeWorkspace(['ok.md'])
    fsRace.throwDirRealpath = true
    expect(dirRealpathFailure.loader.listForSession('s1')).toEqual([])
    fsRace.throwDirRealpath = false
  })

  it('skips files whose resolved real path escapes the agents directory', async () => {
    const { loader } = await makeWorkspace(['outside.md', 'ok.md'])
    fsRace.outsidePath = path.join(tempDir(), 'outside.md')
    expect(loader.listForSession('s1').map((entry) => entry.slug)).toEqual(['ok'])
  })
})
