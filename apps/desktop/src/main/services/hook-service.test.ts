import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHookService, MAX_HOOKS_FILE_BYTES, readHooksFile } from './hook-service.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-hooks-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const hook = (event: string, command: string) => ({ event, command })

function service(options: {
  globalFile: string
  workspacePath?: string
  trusted?: boolean
  hasSession?: boolean
}) {
  const workspaceTrust = { isTrusted: vi.fn(() => options.trusted === true) }
  const service = createHookService({
    globalFile: options.globalFile,
    storage: {
      sessions: {
        get: (id: string) =>
          options.hasSession === false || options.workspacePath === undefined
            ? undefined
            : { sessionId: id, projectId: 'p1', workspacePath: options.workspacePath },
      },
    } as never,
    workspaceTrust: workspaceTrust as never,
  })
  return { service, workspaceTrust }
}

describe('hook-service（M13-04）', () => {
  it('loads global + trusted project hooks in order and reports sources', () => {
    const dir = tempDir()
    const globalFile = path.join(dir, 'hooks.json')
    writeFileSync(globalFile, JSON.stringify({ hooks: [hook('beforeToolCall', 'echo global')] }))
    const workspacePath = path.join(dir, 'project')
    mkdirSync(path.join(workspacePath, '.cairn'), { recursive: true })
    writeFileSync(
      path.join(workspacePath, '.cairn', 'hooks.json'),
      JSON.stringify([hook('afterTurn', 'echo project')]),
    )
    const { service: hooks, workspaceTrust } = service({
      globalFile,
      workspacePath,
      trusted: true,
    })

    expect(hooks.forSession('s1')).toEqual([
      { event: 'beforeToolCall', command: 'echo global' },
      { event: 'afterTurn', command: 'echo project' },
    ])
    expect(workspaceTrust.isTrusted).toHaveBeenCalledWith({ projectId: 'p1', sessionId: 's1' })
    expect(hooks.sourcesForSession('s1')).toEqual([
      {
        source: 'global',
        path: globalFile,
        hooks: [{ event: 'beforeToolCall', command: 'echo global' }],
      },
      {
        source: 'project',
        path: path.join(workspacePath, '.cairn', 'hooks.json'),
        hooks: [{ event: 'afterTurn', command: 'echo project' }],
      },
    ])
  })

  it('ignores project hooks when untrusted or the session is unknown', () => {
    const dir = tempDir()
    const globalFile = path.join(dir, 'hooks.json')
    writeFileSync(globalFile, JSON.stringify([hook('beforeTurn', 'echo global')]))
    const workspacePath = path.join(dir, 'project')
    mkdirSync(path.join(workspacePath, '.cairn'), { recursive: true })
    writeFileSync(
      path.join(workspacePath, '.cairn', 'hooks.json'),
      JSON.stringify([hook('beforeToolCall', 'echo project')]),
    )

    const untrusted = service({ globalFile, workspacePath, trusted: false })
    expect(untrusted.service.forSession('s1')).toEqual([
      { event: 'beforeTurn', command: 'echo global' },
    ])
    expect(untrusted.service.sourcesForSession('s1')).toEqual([
      {
        source: 'global',
        path: globalFile,
        hooks: [{ event: 'beforeTurn', command: 'echo global' }],
      },
    ])

    const missing = service({ globalFile, hasSession: false, trusted: true })
    expect(missing.service.forSession('missing')).toEqual([
      { event: 'beforeTurn', command: 'echo global' },
    ])
    expect(missing.workspaceTrust.isTrusted).not.toHaveBeenCalled()
  })

  it('treats missing, malformed, non-file, symlink and oversized files as empty', () => {
    const dir = tempDir()
    const missing = path.join(dir, 'missing.json')
    expect(readHooksFile(missing)).toEqual([])

    const malformed = path.join(dir, 'malformed.json')
    writeFileSync(malformed, '{ not json')
    expect(readHooksFile(malformed)).toEqual([])

    const directory = path.join(dir, 'dir.json')
    mkdirSync(directory)
    expect(readHooksFile(directory)).toEqual([])

    const oversized = path.join(dir, 'oversized.json')
    writeFileSync(oversized, 'x'.repeat(MAX_HOOKS_FILE_BYTES + 1))
    expect(readHooksFile(oversized)).toEqual([])

    if (process.platform !== 'win32') {
      const target = path.join(dir, 'target.json')
      writeFileSync(target, JSON.stringify([hook('afterToolCall', 'echo target')]))
      const link = path.join(dir, 'link.json')
      symlinkSync(target, link)
      expect(readHooksFile(link)).toEqual([])

      const unreadable = path.join(dir, 'unreadable.json')
      writeFileSync(unreadable, JSON.stringify([hook('afterToolCall', 'echo secret')]))
      chmodSync(unreadable, 0o000)
      try {
        if (process.getuid?.() !== 0) expect(readHooksFile(unreadable)).toEqual([])
      } finally {
        chmodSync(unreadable, 0o600)
      }
    }
  })
})
