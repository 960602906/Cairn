import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { WorktreeLifecycleState } from '@cairn/protocol'
import type * as ShellModule from '@cairn/shell'
import { createMemoryStorage } from '@cairn/storage'
import { copyWorktreeFiles, createWorktreeLifecycleService } from './worktree-lifecycle-service.js'

const shellMocks = vi.hoisted(() => ({
  selectShell: vi.fn(async () => ({ kind: 'sh', exe: '/bin/sh' })),
  runCommand: vi.fn(async () => ({
    exitCode: 0,
    signal: null,
    stdout: 'default-ok',
    stderr: '',
    timedOut: false,
    aborted: false,
    durationMs: 1,
  })),
}))

vi.mock('@cairn/shell', async (importOriginal) => {
  const actual = await importOriginal<typeof ShellModule>()
  return {
    ...actual,
    selectShell: shellMocks.selectShell,
    runCommand: shellMocks.runCommand,
  }
})

const FAKE_SHELL: ShellModule.ShellInfo = {
  kind: 'sh',
  exe: '/bin/sh',
}

function sha256Of(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('worktree-lifecycle-service (M15-04)', () => {
  const dirs: string[] = []
  const makeDir = (prefix: string) => {
    const dir = mkdtempSync(join(tmpdir(), prefix))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('copyWorktreeFiles copies valid files and rejects traversal, symlinks, and size limits', () => {
    const project = makeDir('cairn-wt-src-')
    const worktree = makeDir('cairn-wt-dst-')
    const outside = makeDir('cairn-wt-out-')

    writeFileSync(join(project, '.env.local'), 'SECRET=1\n')
    mkdirSync(join(project, 'sub'), { recursive: true })
    writeFileSync(join(project, 'sub', 'local.json'), '{"ok":true}')
    writeFileSync(join(outside, 'leak.txt'), 'secret')
    symlinkSync(join(outside, 'leak.txt'), join(project, 'sym.txt'))
    mkdirSync(join(project, 'dir-only'), { recursive: true })

    expect(copyWorktreeFiles(project, worktree, ['.env.local', 'sub/local.json'])).toEqual([
      '.env.local',
      'sub/local.json',
    ])
    expect(readFileSync(join(worktree, '.env.local'), 'utf8')).toBe('SECRET=1\n')
    expect(readFileSync(join(worktree, 'sub', 'local.json'), 'utf8')).toBe('{"ok":true}')

    expect(() => copyWorktreeFiles(project, worktree, ['../outside.txt'])).toThrow(/traversal/i)
    expect(() => copyWorktreeFiles(project, worktree, ['/etc/passwd'])).toThrow(/Invalid/i)
    expect(() => copyWorktreeFiles(project, worktree, ['C:\\secret'])).toThrow(/Invalid/i)
    expect(() => copyWorktreeFiles(project, worktree, ['sym.txt'])).toThrow(/Symlink/i)
    expect(() => copyWorktreeFiles(project, worktree, ['missing.txt'])).toThrow(/not found/i)
    expect(() => copyWorktreeFiles(project, worktree, ['dir-only'])).toThrow(/regular file/i)
    expect(() =>
      copyWorktreeFiles(
        project,
        worktree,
        Array.from({ length: 21 }, (_, i) => `f${i}`),
      ),
    ).toThrow(/maximum/i)

    // > 5MB single file rejected
    writeFileSync(join(project, 'big.bin'), Buffer.alloc(5 * 1024 * 1024 + 1))
    expect(() => copyWorktreeFiles(project, worktree, ['big.bin'])).toThrow(/5MB/i)

    // > 20MB cumulative rejected (5 files x 4.5MB)
    const names: string[] = []
    for (let i = 0; i < 5; i += 1) {
      const name = `chunk-${i}.bin`
      writeFileSync(join(project, name), Buffer.alloc(Math.floor(4.5 * 1024 * 1024)))
      names.push(name)
    }
    expect(() => copyWorktreeFiles(project, worktree, names)).toThrow(/20MB/i)
  })

  it('enforces safeMode, project trust, SHA-256 hash trust, and hash invalidation on 1-byte change', async () => {
    const project = makeDir('cairn-wt-proj-')
    const worktree = makeDir('cairn-wt-tree-')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P1', path: project })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      title: 'S1',
      workspacePath: worktree,
    })

    mkdirSync(join(project, '.cairn'), { recursive: true })
    writeFileSync(join(project, '.env.local'), 'PORT=3000\n')
    const configText = JSON.stringify({
      version: 1,
      copyFiles: ['.env.local'],
      setupCommand: 'echo setup-ok',
      teardownCommand: 'echo teardown-ok',
      timeoutMs: 10_000,
    })
    writeFileSync(join(project, '.cairn', 'worktree.json'), configText)
    const hash1 = sha256Of(configText)

    let safeMode = true
    let projectTrusted = false
    const states: WorktreeLifecycleState[] = []
    const runCommandImpl = vi.fn(async () => ({
      exitCode: 0,
      signal: null,
      stdout: 'setup-ok\n',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 12,
    }))
    const onError = vi.fn()

    const service = createWorktreeLifecycleService({
      storage,
      isSafeMode: () => safeMode,
      isProjectTrusted: () => projectTrusted,
      onStateChange: (s) => states.push(s),
      onError,
      selectShellImpl: async () => FAKE_SHELL,
      runCommandImpl,
    })

    // 1. Safe mode skips
    const rSafe = await service.onWorktreeCreated({
      sessionId: 's1',
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    expect(rSafe.stage).toBe('skipped_safe_mode')
    expect(runCommandImpl).not.toHaveBeenCalled()

    // 2. Untrusted project & untrusted hash -> fail-closed
    safeMode = false
    const rUntrusted = await service.onWorktreeCreated({
      sessionId: 's1',
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    expect(rUntrusted.stage).toBe('skipped_untrusted')
    expect(rUntrusted.sha256).toBe(hash1)
    expect(service.getStatus({ projectId: 'p1', sessionId: 's1' })).toMatchObject({
      trustStatus: 'untrusted',
      sha256: hash1,
    })

    // 3. Trust wrong hash throws hash_mismatch
    expect(() => service.trust({ projectId: 'p1', sha256: '0'.repeat(64) })).toThrow(
      /worktree\.hash_mismatch/,
    )

    // 4. Trust current hash & project -> retry runs copyFiles + setupCommand
    projectTrusted = true
    expect(service.trust({ projectId: 'p1', sha256: hash1 })).toEqual({
      ok: true,
      trustStatus: 'trusted',
    })
    const rReady = await service.retry('s1')
    expect(rReady.stage).toBe('ready')
    expect(rReady.copiedFiles).toEqual(['.env.local'])
    expect(readFileSync(join(worktree, '.env.local'), 'utf8')).toBe('PORT=3000\n')
    expect(runCommandImpl).toHaveBeenCalledTimes(1)
    expect(service.getSessionState('s1')?.stage).toBe('ready')

    // 5. Teardown runs when trusted, and swallows errors without blocking cleanup
    await service.runTeardown({ projectId: 'p1', projectPath: project, worktreePath: worktree })
    expect(runCommandImpl).toHaveBeenCalledTimes(2)
    runCommandImpl.mockRejectedValueOnce(new Error('teardown boom'))
    await service.runTeardown({ projectId: 'p1', projectPath: project, worktreePath: worktree })
    expect(onError).toHaveBeenCalledTimes(1)

    // 6. 1-byte change in .cairn/worktree.json invalidates trust
    writeFileSync(join(project, '.cairn', 'worktree.json'), `${configText} `)
    expect(service.getStatus({ projectId: 'p1' }).trustStatus).toBe('hash_changed')
    const rChanged = await service.retry('s1')
    expect(rChanged.stage).toBe('skipped_untrusted')

    // 7. Revoke & clearSessionState
    expect(service.revoke({ projectId: 'p1' })).toEqual({ ok: true, trustStatus: 'untrusted' })
    service.clearSessionState('s1')
    expect(service.getSessionState('s1')).toBeUndefined()
  })

  it('handles missing config, parse errors, setup failure/timeout, and non-isolated retry errors', async () => {
    const project = makeDir('cairn-wt-edge-')
    const worktree = makeDir('cairn-wt-edge-dst-')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P1', path: project })
    storage.sessions.create({
      sessionId: 's-main',
      projectId: 'p1',
      title: 'Main',
      workspacePath: project,
    })
    storage.sessions.create({
      sessionId: 's-wt',
      projectId: 'p1',
      title: 'WT',
      workspacePath: worktree,
    })

    const runCommandImpl = vi.fn(
      async (): Promise<{
        exitCode: number | null
        signal: NodeJS.Signals | null
        stdout: string
        stderr: string
        timedOut: boolean
        aborted: boolean
        durationMs: number
      }> => ({
        exitCode: 1,
        signal: null,
        stdout: '',
        stderr: 'boom',
        timedOut: false,
        aborted: false,
        durationMs: 5,
      }),
    )
    const service = createWorktreeLifecycleService({
      storage,
      selectShellImpl: async () => FAKE_SHELL,
      runCommandImpl,
    })

    // Missing config -> ready
    expect(
      (
        await service.onWorktreeCreated({
          sessionId: 's-wt',
          projectId: 'p1',
          projectPath: project,
          worktreePath: worktree,
        })
      ).stage,
    ).toBe('ready')
    expect(service.getStatus({ projectId: 'p1' }).trustStatus).toBe('none')

    // Invalid JSON -> failed
    mkdirSync(join(project, '.cairn'), { recursive: true })
    writeFileSync(join(project, '.cairn', 'worktree.json'), '{bad json')
    expect(
      (
        await service.onWorktreeCreated({
          sessionId: 's-wt',
          projectId: 'p1',
          projectPath: project,
          worktreePath: worktree,
        })
      ).stage,
    ).toBe('failed')

    // Invalid schema -> failed
    writeFileSync(join(project, '.cairn', 'worktree.json'), JSON.stringify({ version: 2 }))
    expect(service.getStatus({ projectId: 'p1' }).parseError).toBeTruthy()

    // Non-zero exit & timeout
    const valid = JSON.stringify({ version: 1, setupCommand: 'false' })
    writeFileSync(join(project, '.cairn', 'worktree.json'), valid)
    service.trust({ projectId: 'p1', sha256: sha256Of(valid) })
    const failed = await service.retry('s-wt')
    expect(failed.stage).toBe('failed')
    expect(failed.error).toContain('exited with code 1')

    runCommandImpl.mockResolvedValueOnce({
      exitCode: null,
      signal: 'SIGKILL',
      stdout: '',
      stderr: '',
      timedOut: true,
      aborted: false,
      durationMs: 60_000,
    })
    const timedOut = await service.retry('s-wt')
    expect(timedOut.stage).toBe('failed')
    expect(timedOut.error).toContain('timed out')

    // Copy-only config (no setupCommand)
    writeFileSync(join(project, 'a.txt'), 'hi')
    const copyOnly = JSON.stringify({ version: 1, copyFiles: ['a.txt'] })
    writeFileSync(join(project, '.cairn', 'worktree.json'), copyOnly)
    service.trust({ projectId: 'p1', sha256: sha256Of(copyOnly) })
    expect((await service.retry('s-wt')).stage).toBe('ready')

    // Error branches for unknown project/session and non-isolated session
    expect(() => service.getStatus({ projectId: 'missing' })).toThrow(/project\.not_found/)
    expect(() => service.trust({ projectId: 'missing', sha256: '0'.repeat(64) })).toThrow(
      /project\.not_found/,
    )
    await expect(service.retry('missing')).rejects.toThrow(/session\.not_found/)
    await expect(service.retry('s-main')).rejects.toThrow(/worktree\.not_isolated/)

    // copyFiles failure inside onWorktreeCreated & long output truncation + secret redaction
    const badCopy = JSON.stringify({ version: 1, copyFiles: ['missing-file.txt'] })
    writeFileSync(join(project, '.cairn', 'worktree.json'), badCopy)
    service.trust({ projectId: 'p1', sha256: sha256Of(badCopy) })
    const failedCopy = await service.retry('s-wt')
    expect(failedCopy.stage).toBe('failed')
    expect(failedCopy.error).toContain('not found')

    const longOutCfg = JSON.stringify({ version: 1, setupCommand: 'echo hi' })
    writeFileSync(join(project, '.cairn', 'worktree.json'), longOutCfg)
    service.trust({ projectId: 'p1', sha256: sha256Of(longOutCfg) })
    const svcSecrets = createWorktreeLifecycleService({
      storage,
      secrets: () => ['TOPSECRET'],
      selectShellImpl: async () => FAKE_SHELL,
      runCommandImpl: async () => ({
        exitCode: 0,
        signal: null,
        stdout: `TOPSECRET-${'x'.repeat(11_000)}`,
        stderr: '',
        timedOut: false,
        aborted: false,
        durationMs: 1,
      }),
    })
    const longRes = await svcSecrets.retry('s-wt')
    expect(longRes.stage).toBe('ready')
    expect(longRes.output).not.toContain('TOPSECRET')
    expect(longRes.output?.endsWith('…')).toBe(true)

    // No projectWorktreeScriptTrust store fallback + safeMode/untrusted teardown no-ops
    const minimalService = createWorktreeLifecycleService({
      storage: { projects: storage.projects, sessions: storage.sessions },
      isSafeMode: () => true,
      isProjectTrusted: () => false,
    })
    expect(() => minimalService.trust({ projectId: 'p1', sha256: '0'.repeat(64) })).toThrow(
      /worktree\.unavailable/,
    )
    expect(() => minimalService.revoke({ projectId: 'p1' })).toThrow(/worktree\.unavailable/)
    expect(minimalService.getStatus({ projectId: 'p1' }).trustStatus).toBe('untrusted')
    await minimalService.runTeardown({
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    await service.runTeardown({ projectId: 'p1', projectPath: project, worktreePath: worktree })
  })

  it('covers schema root errors, unreadable config, default shell/exec, and failure/teardown branches', async () => {
    const project = makeDir('cairn-wt-branch-')
    const worktree = makeDir('cairn-wt-branch-dst-')
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P1', path: project })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      title: 'S1',
      workspacePath: worktree,
    })
    mkdirSync(join(project, '.cairn'), { recursive: true })
    const configPath = join(project, '.cairn', 'worktree.json')
    const writeConfig = (text: string): string => {
      writeFileSync(configPath, text)
      return sha256Of(text)
    }

    const runImpl = vi.fn(
      async (
        _shell: ShellModule.ShellInfo,
        _command: string,
        _options: unknown,
      ): Promise<{
        exitCode: number | null
        signal: NodeJS.Signals | null
        stdout: string
        stderr: string
        timedOut: boolean
        aborted: boolean
        durationMs: number
      }> => ({
        exitCode: 0,
        signal: null,
        stdout: 'ok',
        stderr: '',
        timedOut: false,
        aborted: false,
        durationMs: 1,
      }),
    )
    const states: WorktreeLifecycleState[] = []
    const service = createWorktreeLifecycleService({
      storage,
      onStateChange: (state) => states.push(state),
      selectShellImpl: async () => FAKE_SHELL,
      runCommandImpl: runImpl as never,
    })

    // Root-level schema issue uses the "root" path prefix
    writeConfig('null')
    expect(service.getStatus({ projectId: 'p1' }).parseError).toMatch(/^root:/)

    // Config path is a directory -> readFileSync fails, parseError without sha256
    const dirProject = makeDir('cairn-wt-dir-')
    mkdirSync(join(dirProject, '.cairn', 'worktree.json'), { recursive: true })
    storage.projects.create({ projectId: 'p2', name: 'P2', path: dirProject })
    const unreadable = await service.onWorktreeCreated({
      sessionId: 's2',
      projectId: 'p2',
      projectPath: dirProject,
      worktreePath: worktree,
    })
    expect(unreadable.stage).toBe('failed')
    expect(unreadable.error).toBeTruthy()
    expect(unreadable.sha256).toBeUndefined()

    // No trust store and no isProjectTrusted -> trusted; empty config is ready without copies
    const bareStorage = { projects: storage.projects, sessions: storage.sessions }
    const bareService = createWorktreeLifecycleService({
      storage: bareStorage,
      isProjectTrusted: () => true,
    })
    writeConfig(JSON.stringify({ version: 1 }))
    expect(bareService.getStatus({ projectId: 'p1' }).trustStatus).toBe('trusted')
    const emptyReady = await bareService.onWorktreeCreated({
      sessionId: 's1',
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    expect(emptyReady.stage).toBe('ready')
    expect(emptyReady.copiedFiles).toBeUndefined()

    // Default selectShell / runCommand implementations
    service.trust({
      projectId: 'p1',
      sha256: writeConfig(JSON.stringify({ version: 1, setupCommand: 'echo default' })),
    })
    shellMocks.selectShell.mockClear()
    shellMocks.runCommand.mockClear()
    const defaultService = createWorktreeLifecycleService({ storage })
    const defaultReady = await defaultService.onWorktreeCreated({
      sessionId: 's1',
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    expect(defaultReady).toMatchObject({ stage: 'ready', output: 'default-ok' })
    expect(shellMocks.selectShell).toHaveBeenCalledWith({ preference: 'auto' })
    expect(shellMocks.runCommand).toHaveBeenCalledTimes(1)

    // Failed setup after copying files reports copiedFiles
    writeFileSync(join(project, '.env.local'), 'A=1\n')
    service.trust({
      projectId: 'p1',
      sha256: writeConfig(
        JSON.stringify({ version: 1, copyFiles: ['.env.local'], setupCommand: 'false' }),
      ),
    })
    runImpl.mockResolvedValueOnce({
      exitCode: 1,
      signal: null,
      stdout: '',
      stderr: 'failed',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    const copiedFailure = await service.retry('s1')
    expect(copiedFailure).toMatchObject({
      stage: 'failed',
      copiedFiles: ['.env.local'],
      error: expect.stringContaining('exited with code 1'),
    })

    // Missing exit code reports "unknown"
    service.trust({
      projectId: 'p1',
      sha256: writeConfig(JSON.stringify({ version: 1, setupCommand: 'noop' })),
    })
    runImpl.mockResolvedValueOnce({
      exitCode: null,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    const unknownExit = await service.retry('s1')
    expect(unknownExit.stage).toBe('failed')
    expect(unknownExit.error).toContain('exited with code unknown')

    // Successful setup with no output omits the output field
    service.trust({
      projectId: 'p1',
      sha256: writeConfig(JSON.stringify({ version: 1, setupCommand: 'true' })),
    })
    runImpl.mockResolvedValueOnce({
      exitCode: 0,
      signal: null,
      stdout: '   ',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    const silentReady = await service.retry('s1')
    expect(silentReady.stage).toBe('ready')
    expect(silentReady.output).toBeUndefined()

    // non-Error thrown by command execution keeps already copied files in catch
    writeFileSync(join(project, 'ok-copy.txt'), 'ok')
    service.trust({
      projectId: 'p1',
      sha256: writeConfig(
        JSON.stringify({ version: 1, copyFiles: ['ok-copy.txt'], setupCommand: 'boom' }),
      ),
    })
    runImpl.mockRejectedValueOnce('plain failure')
    const stringError = await service.retry('s1')
    expect(stringError).toMatchObject({
      stage: 'failed',
      copiedFiles: ['ok-copy.txt'],
      error: 'plain failure',
    })

    // Teardown guard when untrusted
    writeConfig(JSON.stringify({ version: 1, teardownCommand: 'echo td' }))
    const untrustedService = createWorktreeLifecycleService({
      storage: bareStorage,
      isProjectTrusted: () => false,
      selectShellImpl: async () => FAKE_SHELL,
      runCommandImpl: runImpl as never,
    })
    runImpl.mockClear()
    await untrustedService.runTeardown({
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    expect(runImpl).not.toHaveBeenCalled()

    // Teardown without isProjectTrusted defaults trusted and uses default timeout
    service.trust({
      projectId: 'p1',
      sha256: writeConfig(JSON.stringify({ version: 1, teardownCommand: 'echo td' })),
    })
    runImpl.mockClear()
    runImpl.mockResolvedValueOnce({
      exitCode: 0,
      signal: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    await service.runTeardown({
      projectId: 'p1',
      projectPath: project,
      worktreePath: worktree,
    })
    expect(runImpl).toHaveBeenCalledTimes(1)
    expect(runImpl.mock.calls[0]?.[2]).toMatchObject({ timeoutMs: 15_000 })
    expect(states.length).toBeGreaterThan(0)
  })
})
