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

  it('enforces SHA-256 trust, invalidates on 1-byte change, blocks in safeMode, and supports trust/revoke/test', async () => {
    const dir = tempDir()
    const globalFile = path.join(dir, 'hooks.json')
    writeFileSync(globalFile, JSON.stringify([hook('beforeTurn', 'echo global')]))
    const workspacePath = path.join(dir, 'project')
    mkdirSync(path.join(workspacePath, '.cairn'), { recursive: true })
    const projectFile = path.join(workspacePath, '.cairn', 'hooks.json')
    writeFileSync(projectFile, JSON.stringify([hook('beforeToolCall', 'echo proj-v1')]))

    let safeMode = false
    const trustMap = new Map<
      string,
      {
        projectId: string
        configRelPath: string
        sha256: string
        status: 'trusted' | 'untrusted'
        decidedAt: number
      }
    >()
    const runTestImpl = vi.fn(async () => ({
      ok: true,
      decision: 'allow' as const,
      exitCode: 0,
      stdout: 'ok',
      stderr: '',
      durationMs: 4,
    }))
    const hooks = createHookService({
      globalFile,
      storage: {
        sessions: {
          get: (id: string) =>
            id === 's1' ? { sessionId: 's1', projectId: 'p1', workspacePath } : undefined,
        },
        projects: {
          get: (id: string) => (id === 'p1' ? { projectId: 'p1', path: workspacePath } : undefined),
        },
        projectHookTrust: {
          get: (projectId: string, configRelPath: string) =>
            trustMap.get(`${projectId}\0${configRelPath}`),
          set: (input: {
            projectId: string
            configRelPath: string
            sha256: string
            status: 'trusted' | 'untrusted'
          }) => {
            const rec = { ...input, decidedAt: 100 }
            trustMap.set(`${input.projectId}\0${input.configRelPath}`, rec)
            return rec
          },
          revoke: (projectId: string, configRelPath: string) => {
            trustMap.delete(`${projectId}\0${configRelPath}`)
          },
          list: () => [...trustMap.values()],
        },
      } as never,
      workspaceTrust: { isTrusted: () => true } as never,
      safeMode: () => safeMode,
      runTestImpl,
    })

    // 1. Untrusted initially -> project hooks skipped
    const st1 = hooks.status({ projectId: 'p1' })
    expect(st1.project?.trustStatus).toBe('untrusted')
    expect(st1.project?.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(hooks.forSession('s1')).toEqual([{ event: 'beforeTurn', command: 'echo global' }])

    // 2. Explicitly trust current sha256 -> project hooks enabled
    expect(hooks.trust({ projectId: 'p1', sha256: st1.project!.sha256! })).toEqual({
      ok: true,
      trustStatus: 'trusted',
    })
    expect(hooks.status({ sessionId: 's1' }).project?.trustStatus).toBe('trusted')
    expect(hooks.forSession('s1')).toHaveLength(2)

    // 3. 1-byte change invalidates trust -> status becomes 'changed', project hooks skipped
    writeFileSync(projectFile, `${JSON.stringify([hook('beforeToolCall', 'echo proj-v1')])} `)
    const stChanged = hooks.status({ projectId: 'p1' })
    expect(stChanged.project?.trustStatus).toBe('changed')
    expect(stChanged.project?.trustedSha256).toBe(st1.project!.sha256)
    expect(hooks.forSession('s1')).toEqual([{ event: 'beforeTurn', command: 'echo global' }])

    // 4. Re-trust and test safeMode -> safeMode disables ALL hooks and rejects hooks.test
    hooks.trust({ projectId: 'p1', sha256: stChanged.project!.sha256! })
    safeMode = true
    expect(hooks.forSession('s1')).toEqual([])
    await expect(
      hooks.test({ projectId: 'p1', event: 'beforeToolCall', command: 'echo hi' }),
    ).rejects.toThrow()

    // 5. Exit safeMode -> hooks.test works, revoke works
    safeMode = false
    await expect(
      hooks.test({ projectId: 'p1', event: 'beforeToolCall', command: 'echo hi' }),
    ).resolves.toMatchObject({ ok: true, decision: 'allow' })
    expect(hooks.revoke({ projectId: 'p1' })).toEqual({ ok: true, trustStatus: 'untrusted' })
    expect(hooks.status({ projectId: 'p1' }).project?.trustStatus).toBe('untrusted')
    expect(hooks.status({})).toMatchObject({ safeMode: false })

    // missing project throws project.not_found on test
    await expect(
      hooks.test({ projectId: 'unknown', event: 'stop', command: 'echo x' }),
    ).rejects.toThrow()

    // missing .cairn/hooks.json -> trustStatus: 'none'
    rmSync(projectFile)
    expect(hooks.status({ projectId: 'p1' }).project?.trustStatus).toBe('none')

    // invalid JSON global & project hooks -> parseError reported; scoped hooks preserved
    writeFileSync(globalFile, '{bad json')
    writeFileSync(projectFile, '{bad json')
    expect(hooks.status({ projectId: 'p1' }).global.parseError).toBe('Invalid JSON syntax.')
    expect(hooks.status({ projectId: 'p1' }).project?.parseError).toBe('Invalid JSON syntax.')

    // fallback from unknown sessionId to projectId + explicit configRelPath + hook with preset scope
    writeFileSync(
      globalFile,
      JSON.stringify([{ event: 'beforeTurn', command: 'echo g', scope: 'global' }]),
    )
    writeFileSync(projectFile, JSON.stringify([hook('beforeToolCall', 'echo p')]))
    const stFallback = hooks.status({ sessionId: 'missing', projectId: 'p1' })
    expect(stFallback.global.hooks[0]?.scope).toBe('global')
    expect(stFallback.project?.trustStatus).toBe('untrusted')
    hooks.trust({
      projectId: 'p1',
      sha256: stFallback.project!.sha256!,
      configRelPath: '.cairn/hooks.json',
    })
    expect(hooks.sourcesForSession('s1')).toHaveLength(2)
    hooks.revoke({ projectId: 'p1', configRelPath: '.cairn/hooks.json' })
    expect(hooks.sourcesForSession('s1')).toHaveLength(1)

    // without projectHookTrust store -> trust/revoke throw hooks.unavailable; status works
    const noTrust = service({ globalFile, workspacePath, trusted: true })
    expect(noTrust.service.status({ sessionId: 's1' }).project?.trustStatus).toBe('trusted')
    expect(() => noTrust.service.trust({ projectId: 'p1', sha256: 'a'.repeat(64) })).toThrow()
    expect(() => noTrust.service.revoke({ projectId: 'p1' })).toThrow()
  })
})
