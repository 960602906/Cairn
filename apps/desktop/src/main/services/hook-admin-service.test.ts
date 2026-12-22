import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import { createHookAdminService } from './hook-admin-service.js'
import { MAX_HOOKS_FILE_BYTES } from './hook-service.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-hook-admin-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function setup(options?: { trusted?: boolean; safeMode?: boolean }) {
  const dir = tempDir()
  const globalFile = path.join(dir, 'hooks.json')
  writeFileSync(
    globalFile,
    JSON.stringify([{ event: 'afterToolCall', command: 'pnpm exec prettier --write' }]),
  )
  const workspacePath = path.join(dir, 'project')
  mkdirSync(path.join(workspacePath, '.cairn'), { recursive: true })
  writeFileSync(
    path.join(workspacePath, '.cairn', 'hooks.json'),
    JSON.stringify([
      { event: 'beforeToolCall', command: 'node scripts/deny.js' },
      { event: 'afterTurn', command: 'node scripts/notify.js', enabled: false },
      {},
    ]),
  )
  const onHooksChanged = vi.fn()
  const revealPath = vi.fn()
  const service = createHookAdminService({
    globalFile,
    storage: {
      sessions: {
        get: () => ({ sessionId: 's1', projectId: 'p1', workspacePath }),
      },
      projects: {
        get: () => ({
          projectId: 'p1',
          name: 'Cairn',
          path: workspacePath,
          trustState: options?.trusted === false ? 'unknown' : 'trusted',
        }),
      },
    } as never,
    workspaceTrust: {
      isTrusted: () => options?.trusted !== false && options?.safeMode !== true,
      configStatus: vi.fn(),
    } as never,
    revealPath,
    safeMode: () => options?.safeMode === true,
    onHooksChanged,
  })
  return { service, globalFile, workspacePath, onHooksChanged, revealPath }
}

describe('hook-admin-service', () => {
  it('lists global-only settings without a session id', () => {
    const { service } = setup()
    const view = service.listSettings({})
    expect(view.groups).toHaveLength(1)
    expect(view.groups[0]?.source).toBe('global')
  })

  it('stringifies object matchers in settings entries', () => {
    const dir = tempDir()
    const globalFile = path.join(dir, 'hooks.json')
    writeFileSync(
      globalFile,
      JSON.stringify([
        { event: 'beforeToolCall', command: 'node hook.js', matcher: { tool: ['edit_file'] } },
      ]),
    )
    const service = createHookAdminService({
      globalFile,
      storage: { sessions: { get: () => undefined }, projects: { get: () => undefined } } as never,
      workspaceTrust: { isTrusted: () => true, configStatus: vi.fn() } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
      onHooksChanged: vi.fn(),
    })
    const entry = service.listSettings({}).groups[0]!.entries[0]!
    expect(entry.matcher).toBe(JSON.stringify({ tool: ['edit_file'] }))
  })

  it('marks project hooks blocked in safe mode', () => {
    const { service } = setup({ trusted: true, safeMode: true })
    const projectGroup = service.listSettings({ sessionId: 's1' }).groups[1]
    expect(projectGroup?.loaded).toBe(false)
    expect(projectGroup?.blockedReason).toBe('safe_mode')
  })

  it('marks project hooks blocked when the workspace is untrusted', () => {
    const { service } = setup({ trusted: false })
    expect(service.listSettings({ sessionId: 's1' }).groups[1]?.blockedReason).toBe('untrusted')
  })

  it('lists settings with skipped entries and untrusted project state', () => {
    const trusted = setup({ trusted: true })
    const view = trusted.service.listSettings({ sessionId: 's1' })
    expect(view.groups).toHaveLength(2)
    expect(view.groups[1]?.loaded).toBe(true)
    expect(view.groups[1]?.entries.some((entry) => entry.state === 'skipped')).toBe(true)

    const untrusted = setup({ trusted: false })
    const blocked = untrusted.service.listSettings({ sessionId: 's1' })
    expect(blocked.groups[1]?.loaded).toBe(false)
    expect(
      blocked.groups[1]?.entries.every((entry) =>
        entry.state === 'skipped' ? true : entry.state === 'not_loaded',
      ),
    ).toBe(true)
  })

  it('rejects enabling a skipped hook entry', () => {
    const { service } = setup({ trusted: true })
    const skipped = service
      .listSettings({ sessionId: 's1' })
      .groups[1]!.entries.find((entry) => entry.state === 'skipped')!
    expect(() =>
      service.setEnabled({
        sessionId: 's1',
        hookId: skipped.hookId,
        fingerprint: skipped.fingerprint!,
        enabled: true,
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.not_found' }))
  })

  it('setEnabled works without a session id for global hooks', () => {
    const { service, onHooksChanged } = setup({ trusted: true })
    const entry = service.listSettings({}).groups[0]!.entries[0]!
    service.setEnabled({
      hookId: entry.hookId,
      fingerprint: entry.fingerprint!,
      enabled: false,
    })
    expect(onHooksChanged).toHaveBeenCalledWith(undefined)
  })

  it('setEnabled updates only the enabled flag and preserves invalid entries', () => {
    const { service, globalFile } = setup()
    const before = service.listSettings({ sessionId: 's1' })
    const target = before.groups[0]!.entries[0]!
    service.setEnabled({
      sessionId: 's1',
      hookId: target.hookId,
      fingerprint: target.fingerprint!,
      enabled: false,
    })
    const saved = JSON.parse(readFileSync(globalFile, 'utf8'))
    expect(saved[0].enabled).toBe(false)

    const project = service.listSettings({ sessionId: 's1' }).groups[1]!.entries[1]!
    expect(project.state).toBe('disabled')
  })

  it('rejects stale fingerprints when toggling enabled state', () => {
    const { service } = setup({ trusted: true })
    const entry = service.listSettings({ sessionId: 's1' }).groups[0]!.entries[0]!
    expect(() =>
      service.setEnabled({
        sessionId: 's1',
        hookId: entry.hookId,
        fingerprint: 'deadbeef',
        enabled: false,
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.stale' }))
  })

  it('rejects project hook writes when the project is untrusted', () => {
    const { service } = setup({ trusted: false })
    expect(() =>
      service.createForAgent('s1', {
        source: 'project',
        event: 'afterTurn',
        command: 'node notify.js',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.project_untrusted' }))
  })

  it('rejects project writes when untrusted and stale fingerprints', () => {
    const { service } = setup({ trusted: false })
    const entry = service.listSettings({ sessionId: 's1' }).groups[1]!.entries[0]!
    expect(() =>
      service.setEnabled({
        sessionId: 's1',
        hookId: entry.hookId,
        fingerprint: entry.fingerprint!,
        enabled: true,
      }),
    ).toThrowError(RpcError)

    const trusted = setup({ trusted: true })
    const valid = trusted.service.listSettings({ sessionId: 's1' }).groups[0]!.entries[0]!
    expect(() =>
      trusted.service.updateForAgent('s1', {
        hookId: valid.hookId,
        fingerprint: 'deadbeefdeadbeef',
        command: 'echo nope',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.stale' }))
  })

  it('reports agent list blocked reasons and invalid delete ids', () => {
    const untrusted = setup({ trusted: false })
    expect(untrusted.service.listForAgent('s1').projectHooksBlockedReason).toBe('untrusted')
    const safe = setup({ trusted: true, safeMode: true })
    expect(safe.service.listForAgent('s1').projectHooksBlockedReason).toBe('safe_mode')
    const { service } = setup({ trusted: true })
    expect(() => service.deleteForAgent('s1', { hookId: 'nope', fingerprint: 'x' })).toThrowError(
      expect.objectContaining({ code: 'hooks.invalid_id' }),
    )
  })

  it('creates, updates and deletes hooks for the agent API', () => {
    const { service, onHooksChanged } = setup()
    const created = service.createForAgent('s1', {
      source: 'global',
      event: 'beforeTurn',
      command: 'echo hi',
    })
    expect(created.hooks.some((hook) => hook.command === 'echo hi')).toBe(true)
    expect(onHooksChanged).toHaveBeenCalled()

    const target = created.hooks.find((hook) => hook.command === 'echo hi')!
    const updated = service.updateForAgent('s1', {
      hookId: target.hookId,
      fingerprint: readFingerprint(service, 'global', target.hookId),
      event: 'afterToolCall',
      matcher: 'run_command',
      timeoutMs: 12_000,
      allowUnattended: true,
      enabled: true,
    })
    expect(updated.hooks.find((hook) => hook.hookId === target.hookId)?.matcher).toBe('run_command')

    const live = service.listSettings({ sessionId: 's1' }).groups[0]!.entries[0]!
    expect(() =>
      service.updateForAgent('s1', {
        hookId: live.hookId,
        fingerprint: live.fingerprint!,
        timeoutMs: 50,
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.invalid' }))

    service.deleteForAgent('s1', {
      hookId: target.hookId,
      fingerprint: readFingerprint(service, 'global', target.hookId),
    })
    expect(service.listForAgent('s1').hooks.some((hook) => hook.hookId === target.hookId)).toBe(
      false,
    )
  })

  it('marks project hooks blocked in safe mode and rejects project writes', () => {
    const { service } = setup({ trusted: true, safeMode: true })
    const view = service.listSettings({ sessionId: 's1' })
    expect(view.groups[1]?.loaded).toBe(false)
    expect(view.groups[1]?.blockedReason).toBe('safe_mode')
    const entry = view.groups[1]!.entries[0]!
    expect(() =>
      service.setEnabled({
        sessionId: 's1',
        hookId: entry.hookId,
        fingerprint: entry.fingerprint!,
        enabled: false,
      }),
    ).toThrowError(RpcError)
    expect(() =>
      service.createForAgent('s1', {
        source: 'project',
        event: 'beforeTurn',
        command: 'echo',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.safe_mode' }))
  })

  it('rejects invalid ids, reveal without project and bad files', () => {
    const { service, globalFile } = setup()
    expect(() =>
      service.setEnabled({
        sessionId: 's1',
        hookId: 'bad',
        fingerprint: 'x',
        enabled: true,
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.invalid_id' }))

    writeFileSync(globalFile, '{not json')
    expect(() =>
      service.createForAgent('s1', {
        source: 'global',
        event: 'beforeTurn',
        command: 'echo',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.invalid_file' }))

    const oversized = setup({ trusted: true })
    writeFileSync(oversized.globalFile, Buffer.alloc(MAX_HOOKS_FILE_BYTES + 1, 0x20))
    expect(() =>
      oversized.service.createForAgent('s1', {
        source: 'global',
        event: 'beforeTurn',
        command: 'echo',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.invalid_file' }))

    const linked = setup({ trusted: true })
    const target = path.join(path.dirname(linked.globalFile), 'real-hooks.json')
    writeFileSync(target, JSON.stringify([{ event: 'beforeTurn', command: 'echo' }]))
    rmSync(linked.globalFile)
    symlinkSync(target, linked.globalFile)
    expect(() =>
      linked.service.createForAgent('s1', {
        source: 'global',
        event: 'beforeTurn',
        command: 'echo two',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.invalid_file' }))

    const noSession = createHookAdminService({
      globalFile: path.join(tempDir(), 'hooks.json'),
      storage: { sessions: { get: () => undefined }, projects: { get: () => undefined } } as never,
      workspaceTrust: { isTrusted: () => true, configStatus: vi.fn() } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
    })
    expect(() => noSession.revealFile({ source: 'project', sessionId: undefined })).toThrowError(
      expect.objectContaining({ code: 'hooks.no_project' }),
    )

    const { service: trusted, revealPath } = setup({ trusted: true })
    trusted.revealFile({ sessionId: 's1', source: 'global' })
    revealPath.mockClear()
    trusted.revealFile({ sessionId: 's1', source: 'project' })
    expect(revealPath).toHaveBeenCalled()
    expect(trusted.listForAgent('s1').hooks.length).toBeGreaterThan(0)
    expect(() =>
      trusted.createForAgent('s1', {
        source: 'global',
        event: 'beforeTurn',
        command: '',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.invalid' }))
  })

  it('returns loaded configs only for trusted projects', () => {
    const untrusted = setup({ trusted: false })
    expect(untrusted.service.configsForSession('s1')).toHaveLength(1)
    const trusted = setup({ trusted: true })
    expect(trusted.service.configsForSession('s1').length).toBeGreaterThan(1)
  })

  it('appends plugin hooks after global and project configs (M16-01)', () => {
    const dir = tempDir()
    const globalFile = path.join(dir, 'hooks.json')
    writeFileSync(globalFile, JSON.stringify([{ event: 'beforeToolCall', command: 'echo global' }]))
    const workspacePath = path.join(dir, 'project')
    mkdirSync(path.join(workspacePath, '.cairn'), { recursive: true })
    writeFileSync(
      path.join(workspacePath, '.cairn', 'hooks.json'),
      JSON.stringify([{ event: 'afterToolCall', command: 'echo project' }]),
    )
    const service = createHookAdminService({
      globalFile,
      storage: {
        sessions: {
          get: () => ({ sessionId: 's1', projectId: 'p1', workspacePath }),
        },
        projects: {
          get: () => ({
            projectId: 'p1',
            name: 'Cairn',
            path: workspacePath,
            trustState: 'trusted',
          }),
        },
      } as never,
      workspaceTrust: { isTrusted: () => true, configStatus: vi.fn() } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
      pluginHooksForSession: () => [
        { event: 'afterToolCall', command: 'echo plugin', scope: 'global' },
      ],
    })
    const configs = service.configsForSession('s1')
    expect(configs.map((item) => item.command)).toEqual([
      'echo global',
      'echo project',
      'echo plugin',
    ])
  })

  it('lists agent hooks without a session and omits removed projects from configs', () => {
    const dir = tempDir()
    const globalFile = path.join(dir, 'hooks.json')
    writeFileSync(globalFile, JSON.stringify([{ event: 'beforeTurn', command: 'echo' }]))
    const workspacePath = path.join(dir, 'project')
    mkdirSync(path.join(workspacePath, '.cairn'), { recursive: true })
    writeFileSync(
      path.join(workspacePath, '.cairn', 'hooks.json'),
      JSON.stringify([{ event: 'afterTurn', command: 'done' }]),
    )
    const service = createHookAdminService({
      globalFile,
      storage: {
        sessions: {
          get: (id: string) =>
            id === 's1' ? { sessionId: 's1', projectId: 'p1', workspacePath } : undefined,
        },
        projects: {
          get: () => ({
            projectId: 'p1',
            name: 'gone',
            path: workspacePath,
            removedAt: 1,
          }),
        },
      } as never,
      workspaceTrust: { isTrusted: () => true, configStatus: vi.fn() } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
    })
    expect(service.listForAgent('missing').projectHooksBlockedReason).toBe('no_session')

    const noProject = createHookAdminService({
      globalFile,
      storage: {
        sessions: {
          get: () => ({ sessionId: 's2', projectId: 'missing', workspacePath }),
        },
        projects: { get: () => undefined },
      } as never,
      workspaceTrust: { isTrusted: () => true, configStatus: vi.fn() } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
    })
    expect(noProject.listForAgent('s2').projectHooksBlockedReason).toBe('no_project')
    expect(() =>
      noProject.createForAgent('s2', {
        source: 'project',
        event: 'beforeTurn',
        command: 'echo',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.no_project' }))
    expect(service.configsForSession('s1')).toHaveLength(1)

    const trusted = setup({ trusted: true })
    expect(() =>
      trusted.service.deleteForAgent('s1', {
        hookId: 'global:99',
        fingerprint: 'missing',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.not_found' }))
    const entry = trusted.service.listSettings({ sessionId: 's1' }).groups[0]!.entries[0]!
    expect(() =>
      trusted.service.deleteForAgent('s1', {
        hookId: entry.hookId,
        fingerprint: 'stale',
      }),
    ).toThrowError(expect.objectContaining({ code: 'hooks.stale' }))
  })
})

function readFingerprint(
  service: ReturnType<typeof createHookAdminService>,
  source: 'global' | 'project',
  hookId: string,
): string {
  const entry = service
    .listSettings({ sessionId: 's1' })
    .groups.find((group) => group.source === source)
    ?.entries.find((item) => item.hookId === hookId)
  if (!entry?.fingerprint) throw new Error('missing fingerprint')
  return entry.fingerprint
}
