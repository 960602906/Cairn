import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HookBus, HookConfig, HookContext, ToolPipelineHookInput } from '@cairn/core'
import type { SandboxRunner, ShellInfo } from '@cairn/shell'
import {
  createHostHookBus,
  createHostHookBusForInit,
  createHostToolPipelineHooks,
  createHostTurnHooks,
  DEFAULT_HOOK_TIMEOUT_MS,
  registerHostHookReloadHandler,
} from './host-hooks.js'

const mocks = vi.hoisted(() => ({
  selectShell: vi.fn(),
  createSandboxRunner: vi.fn(),
  runCommand: vi.fn(),
  defaultLinuxSandboxBinDir: vi.fn(() => '/bin'),
  defaultLinuxSandboxPath: vi.fn((dir: string) => `${dir}/cairn-linux-sandbox`),
}))

vi.mock('@cairn/shell', async (importOriginal) => {
  const actual = await importOriginal()
  return { ...(actual as Record<string, unknown>), ...mocks }
})

const shell: ShellInfo = { kind: 'bash', exe: '/bin/bash' }
const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-host-hooks-'))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const signal = () => new AbortController().signal
const config = (over: Partial<HookConfig> = {}): HookConfig => ({
  event: 'beforeToolCall',
  command: 'echo ok',
  ...over,
})
const okResult = (over: Record<string, unknown> = {}) => ({
  exitCode: 0,
  signal: null,
  stdout: '',
  stderr: '',
  aborted: false,
  timedOut: false,
  durationMs: 12,
  ...over,
})

beforeEach(() => {
  vi.clearAllMocks()
  mocks.selectShell.mockResolvedValue(shell)
  mocks.runCommand.mockResolvedValue(okResult())
  mocks.createSandboxRunner.mockResolvedValue({ run: vi.fn() })
})

describe('host-hooks：createHostHookBus（M13-04）', () => {
  it('returns undefined without configs and skips shell selection', async () => {
    expect(await createHostHookBus({ sessionId: 's1', workspacePath: '/w' })).toBeUndefined()
    expect(mocks.selectShell).not.toHaveBeenCalled()
  })

  it('runs hooks through runCommand with event/depth/session env and no sandbox when unavailable', async () => {
    const bus = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config({ timeoutMs: 2500 })],
      sandbox: {
        policy: { profile: 'workspace-write', network: 'none' },
        capability: {
          available: false,
          supported: true,
          mechanism: 'seatbelt',
          networkIsolated: true,
          checks: {
            restrictedToken: false,
            lowIntegrity: false,
            jobObject: false,
            appContainer: false,
          },
        },
      },
    })
    expect(bus).toBeDefined()
    const gate = await bus!.beforeToolCall(
      { sessionId: 's1', workspacePath: '/w', toolName: 'write_file', filePath: 'a.ts' },
      signal(),
    )
    expect(gate.action).toBe('allow')
    expect(mocks.runCommand).toHaveBeenCalledWith(
      shell,
      'echo ok',
      expect.objectContaining({
        cwd: '/w',
        timeoutMs: 2500,
        extraEnv: expect.objectContaining({
          CAIRN_HOOK_EVENT: 'beforeToolCall',
          CAIRN_HOOK_DEPTH: '1',
          CAIRN_SESSION_ID: 's1',
          CAIRN_WORKSPACE: '/w',
        }),
      }),
    )
    expect(mocks.runCommand.mock.calls[0]![2]).not.toHaveProperty('sandbox')
    expect(mocks.createSandboxRunner).not.toHaveBeenCalled()
  })

  it('creates and passes a sandbox runner when capability is available', async () => {
    const runner = { run: vi.fn() }
    mocks.createSandboxRunner.mockResolvedValue(runner)
    const bus = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      sandbox: {
        policy: { profile: 'read-only', network: 'none' },
        capability: {
          available: true,
          supported: true,
          mechanism: 'appcontainer',
          networkIsolated: false,
          checks: {
            restrictedToken: true,
            lowIntegrity: true,
            jobObject: true,
            appContainer: true,
          },
        },
        appContainerName: 'cairn-test',
      },
    })
    expect(mocks.createSandboxRunner).toHaveBeenCalledWith(
      expect.objectContaining({
        mechanism: 'appcontainer',
        appContainer: { name: 'cairn-test' },
      }),
    )
    await bus!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal())
    expect(mocks.runCommand).toHaveBeenCalledWith(
      shell,
      'echo ok',
      expect.objectContaining({
        timeoutMs: DEFAULT_HOOK_TIMEOUT_MS,
        sandbox: { runner, policy: { profile: 'read-only', network: 'none' } },
      }),
    )
  })

  it('reports shell and sandbox startup failures as hook failures', async () => {
    mocks.selectShell.mockRejectedValueOnce(new Error('no shell'))
    const noShell = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
    })
    expect(
      await noShell!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('no shell') })

    mocks.selectShell.mockResolvedValue(shell)
    mocks.createSandboxRunner.mockRejectedValueOnce(new Error('no sandbox'))
    const noSandbox = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      sandbox: {
        policy: { profile: 'read-only', network: 'none' },
        capability: {
          available: true,
          supported: true,
          mechanism: 'restricted-token',
          networkIsolated: false,
          checks: {
            restrictedToken: true,
            lowIntegrity: true,
            jobObject: true,
            appContainer: false,
          },
        },
      },
    })
    expect(
      await noSandbox!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('no sandbox') })
  })

  it('maps nonzero, timeout, abort, null exit code and thrown errors', async () => {
    const bus = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config(), config(), config(), config(), config()],
    })
    mocks.runCommand
      .mockResolvedValueOnce(okResult({ exitCode: 2, stderr: 'bad' }))
      .mockResolvedValueOnce(okResult({ exitCode: null, timedOut: true }))
      .mockResolvedValueOnce(okResult({ exitCode: null, aborted: true }))
      .mockResolvedValueOnce(okResult({ exitCode: null }))
      .mockRejectedValueOnce(new Error('spawn failed'))
    for (const expected of ['bad', 'timed out', 'aborted', 'Hook failed', 'spawn failed']) {
      const gate = await bus!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal())
      expect(gate.action).toBe('deny')
      expect(gate.reason).toContain(expected)
    }
  })

  it('injects a redacted CAIRN_HOOK_CONTEXT JSON payload', async () => {
    const bus = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config({ allowUnattended: true })],
      secrets: ['super-secret-token'],
    })
    await bus!.beforeToolCall(
      {
        sessionId: 's1',
        workspacePath: '/w',
        turnId: 't1',
        toolCallId: 'c1',
        toolName: 'write_file',
        filePath: 'super-secret-token.txt',
        unattended: true,
      },
      signal(),
    )
    const extraEnv = mocks.runCommand.mock.calls[0]![2].extraEnv as Record<string, string>
    expect(extraEnv.CAIRN_HOOK_CONTEXT).not.toContain('super-secret-token')
    expect(JSON.parse(extraEnv.CAIRN_HOOK_CONTEXT!)).toMatchObject({
      sessionId: 's1',
      workspacePath: '/w',
      turnId: 't1',
      toolCallId: 'c1',
      toolName: 'write_file',
      unattended: true,
      depth: 1,
    })
  })

  it('forwards shell preference and hooks via createHostHookBusForInit', async () => {
    expect(
      await createHostHookBusForInit(
        { sessionId: 's1', workspacePath: '/w', mode: 'interactive' },
        undefined,
      ),
    ).toBeUndefined()
    const bus = await createHostHookBusForInit(
      {
        sessionId: 's1',
        workspacePath: '/w',
        mode: 'interactive',
        shell: 'cmd',
        hooks: [config()],
      },
      undefined,
      ['secret-value'],
    )
    expect(bus).toBeDefined()
    expect(mocks.selectShell).toHaveBeenCalledWith({ preference: 'cmd' })

    await createHostHookBusForInit(
      { sessionId: 's1', workspacePath: '/w', mode: 'interactive', hooks: [config()] },
      {
        policy: { profile: 'read-only', network: 'none' },
        capability: {
          available: false,
          supported: true,
          mechanism: 'seatbelt',
          networkIsolated: true,
          checks: {
            restrictedToken: false,
            lowIntegrity: false,
            jobObject: false,
            appContainer: false,
            seatbelt: true,
          },
        },
      },
    )
  })

  it('supports injected runner/clock and non-Error failure fallbacks', async () => {
    const times = [100, 107]
    const injected = vi.fn(async () => ({ run: vi.fn() }) as unknown as SandboxRunner)
    const bus = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      sandbox: {
        policy: { profile: 'read-only', network: 'none' },
        capability: {
          available: true,
          supported: true,
          mechanism: 'appcontainer',
          networkIsolated: false,
          checks: {
            restrictedToken: true,
            lowIntegrity: true,
            jobObject: true,
            appContainer: true,
          },
        },
      },
      selectShellImpl: async () => shell,
      createSandboxRunnerImpl: injected,
      now: () => times.shift() ?? 200,
    })
    await bus!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal())
    expect(injected).toHaveBeenCalledWith(
      expect.not.objectContaining({ appContainer: expect.anything() }),
    )
    expect(mocks.selectShell).not.toHaveBeenCalled()

    const plainShell = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      selectShellImpl: async () => {
        throw 'plain shell failure'
      },
      now: () => 1,
    })
    expect(
      await plainShell!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('plain shell failure') })

    const undefinedShell = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      selectShellImpl: async () => {
        throw undefined
      },
    })
    expect(
      await undefinedShell!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('shell unavailable') })

    const plainSandbox = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      selectShellImpl: async () => shell,
      createSandboxRunnerImpl: async () => {
        throw 'plain sandbox failure'
      },
      sandbox: {
        policy: { profile: 'read-only', network: 'none' },
        capability: {
          available: true,
          supported: true,
          mechanism: 'restricted-token',
          networkIsolated: false,
          checks: {
            restrictedToken: true,
            lowIntegrity: true,
            jobObject: true,
            appContainer: false,
          },
        },
      },
    })
    expect(
      await plainSandbox!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('plain sandbox failure') })

    const undefinedSandbox = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      selectShellImpl: async () => shell,
      createSandboxRunnerImpl: async () => {
        throw undefined
      },
      sandbox: {
        policy: { profile: 'read-only', network: 'none' },
        capability: {
          available: true,
          supported: true,
          mechanism: 'restricted-token',
          networkIsolated: false,
          checks: {
            restrictedToken: true,
            lowIntegrity: true,
            jobObject: true,
            appContainer: false,
          },
        },
      },
    })
    expect(
      await undefinedSandbox!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('sandbox unavailable') })

    const plainRun = await createHostHookBus({
      sessionId: 's1',
      workspacePath: '/w',
      hooks: [config()],
      selectShellImpl: async () => shell,
    })
    mocks.runCommand.mockRejectedValueOnce('plain run failure')
    expect(
      await plainRun!.beforeToolCall({ sessionId: 's1', workspacePath: '/w' }, signal()),
    ).toMatchObject({ action: 'deny', reason: expect.stringContaining('plain run failure') })
  })
})

describe('host-hooks：适配器', () => {
  it('maps ToolPipeline input including optional filePath', async () => {
    const bus = {
      beforeToolCall: vi.fn(async () => ({ action: 'allow', notes: [] })),
      afterToolCall: vi.fn(async () => ({ notes: [] })),
    } as unknown as HookBus
    const hooks = createHostToolPipelineHooks(bus, {
      sessionId: 's1',
      workspacePath: '/w',
      unattended: true,
    })
    const input = (paths?: readonly string[]): ToolPipelineHookInput => ({
      toolName: 'write_file',
      input: {},
      targets: paths === undefined ? {} : { paths },
      workspaceRoot: '/w',
      signal: signal(),
    })
    await hooks.beforeToolCall(input(['a.ts']))
    await hooks.afterToolCall(input())
    expect(bus.beforeToolCall).toHaveBeenCalledWith(
      expect.objectContaining({
        sessionId: 's1',
        workspacePath: '/w',
        unattended: true,
        toolName: 'write_file',
        filePath: 'a.ts',
      }),
      expect.anything(),
    )
    expect(bus.afterToolCall).toHaveBeenCalledWith(
      expect.not.objectContaining({ filePath: expect.anything() }),
      expect.anything(),
    )
  })

  it('maps turn hooks and joins notes', async () => {
    const bus = {
      beforeTurn: vi
        .fn()
        .mockResolvedValueOnce({ notes: ['one', 'two'] })
        .mockResolvedValueOnce({ notes: [] }),
      afterTurn: vi.fn(async () => ({ notes: [] })),
    } as unknown as HookBus
    const turns = createHostTurnHooks(
      bus,
      { sessionId: 's1', workspacePath: '/w', unattended: false },
      signal(),
    )
    expect(await turns.beforeTurn('t1')).toBe('one\ntwo')
    expect(await turns.beforeTurn('t2')).toBeUndefined()
    await turns.afterTurn('t1')
    expect(bus.afterTurn).toHaveBeenCalledWith(
      expect.objectContaining({ turnId: 't1', sessionId: 's1' } satisfies Partial<HookContext>),
      expect.anything(),
    )
  })

  it('snapshots target files and reports create/modify/delete changes', async () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'a.ts'), 'one\n')
    writeFileSync(path.join(dir, 'gone.ts'), 'bye\n')
    writeFileSync(path.join(dir, 'same.ts'), 'same\n')
    mkdirSync(path.join(dir, 'folder'))
    const bus = {
      beforeToolCall: vi.fn(async () => ({ action: 'allow', notes: [] })),
      afterToolCall: vi.fn(async (context: HookContext) => {
        if (context.filePath === 'a.ts') writeFileSync(path.join(dir, 'a.ts'), 'one\ntwo\n')
        if (context.filePath === 'new.ts') writeFileSync(path.join(dir, 'new.ts'), 'new\n')
        if (context.filePath === 'gone.ts') rmSync(path.join(dir, 'gone.ts'))
        return { notes: ['done'] }
      }),
    } as unknown as HookBus
    const hooks = createHostToolPipelineHooks(bus, {
      sessionId: 's1',
      workspacePath: dir,
      unattended: false,
    })
    const input = (paths?: readonly string[]): ToolPipelineHookInput => ({
      toolName: 'write_file',
      input: {},
      targets: paths === undefined ? {} : { paths },
      workspaceRoot: dir,
      signal: signal(),
    })

    const modified = await hooks.afterToolCall(input(['a.ts']))
    expect(modified.notes).toEqual(['done'])
    expect(modified.changes).toHaveLength(1)
    expect(modified.changes![0]).toMatchObject({
      path: 'a.ts',
      kind: 'modify',
      added: 1,
      removed: 0,
    })
    expect(Buffer.from(modified.changes![0]!.after!).toString('utf8')).toBe('one\ntwo\n')

    const created = await hooks.afterToolCall(input(['new.ts']))
    expect(created.changes![0]).toMatchObject({
      path: 'new.ts',
      kind: 'create',
      added: 1,
      removed: 0,
    })
    expect(created.changes![0]!.before).toBeUndefined()

    const deleted = await hooks.afterToolCall(input(['gone.ts']))
    expect(deleted.changes![0]).toMatchObject({
      path: 'gone.ts',
      kind: 'delete',
      added: 0,
      removed: 1,
    })
    expect(deleted.changes![0]!.after).toBeUndefined()

    expect((await hooks.afterToolCall(input(['same.ts']))).changes).toEqual([])
    expect((await hooks.afterToolCall(input(['folder']))).changes).toEqual([])
    expect((await hooks.afterToolCall(input(['../outside.ts']))).changes).toEqual([])
    expect((await hooks.afterToolCall(input())).changes).toEqual([])
  })

  it('serializes afterToolCall hooks that target the same files', async () => {
    const dir = tempDir()
    writeFileSync(path.join(dir, 'a.ts'), 'x\n')
    let active = 0
    let maxActive = 0
    const bus = {
      beforeToolCall: vi.fn(async () => ({ action: 'allow', notes: [] })),
      afterToolCall: vi.fn(async () => {
        active += 1
        maxActive = Math.max(maxActive, active)
        await new Promise((resolve) => setTimeout(resolve, 5))
        active -= 1
        return { notes: [] }
      }),
    } as unknown as HookBus
    const hooks = createHostToolPipelineHooks(bus, {
      sessionId: 's1',
      workspacePath: dir,
      unattended: false,
    })
    const input: ToolPipelineHookInput = {
      toolName: 'write_file',
      input: {},
      targets: { paths: ['a.ts'] },
      workspaceRoot: dir,
      signal: signal(),
    }
    await Promise.all([hooks.afterToolCall(input), hooks.afterToolCall(input)])
    expect(maxActive).toBe(1)
  })
})

describe('registerHostHookReloadHandler', () => {
  it('calls setConfigs on the active bus when present', () => {
    const setConfigs = vi.fn()
    let reload: ((params: { hooks: readonly [] }) => Record<string, never>) | undefined
    registerHostHookReloadHandler(
      {
        handle: (_method, handler) => {
          reload = handler
        },
      },
      () =>
        ({
          setConfigs,
        }) as unknown as HookBus,
    )
    reload!({ hooks: [] })
    expect(setConfigs).toHaveBeenCalledWith([])
  })

  it('ignores reload when no bus is connected', () => {
    let reload: ((params: { hooks: readonly [] }) => Record<string, never>) | undefined
    registerHostHookReloadHandler(
      {
        handle: (_method, handler) => {
          reload = handler
        },
      },
      () => undefined,
    )
    expect(() => reload!({ hooks: [] })).not.toThrow()
  })
})
