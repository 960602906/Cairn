import { describe, expect, it, vi } from 'vitest'
import type { AbortSignalLike } from './runtime.js'
import {
  createHookBus,
  decodeHookBytes,
  hookMatches,
  parseHookConfigs,
  type HookConfig,
  type HookContext,
  type HookRunResult,
} from './hooks.js'

const signal = {
  aborted: false,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
} as unknown as AbortSignalLike

const context: HookContext = {
  sessionId: 's1',
  workspacePath: '/work',
  turnId: 't1',
  toolCallId: 'c1',
  toolName: 'edit_file',
  filePath: 'src/a.ts',
}

const config = (patch: Partial<HookConfig> = {}): HookConfig => ({
  event: 'beforeToolCall',
  command: 'echo ok',
  ...patch,
})

const result = (patch: Partial<HookRunResult> = {}): HookRunResult => ({
  ok: true,
  stdout: '',
  stderr: '',
  durationMs: 1,
  ...patch,
})

describe('hook config parsing', () => {
  it('accepts arrays and {hooks}, skipping invalid entries', () => {
    expect(parseHookConfigs(undefined)).toEqual([])
    expect(parseHookConfigs('not json')).toEqual([])
    expect(parseHookConfigs('{}')).toEqual([])
    expect(
      parseHookConfigs(
        JSON.stringify({
          hooks: [
            config({ event: 'afterTurn', command: 'echo done' }),
            { event: 'nope', command: 'x' },
            { event: 'beforeToolCall' },
          ],
        }),
      ),
    ).toEqual([config({ event: 'afterTurn', command: 'echo done' })])
    expect(parseHookConfigs(JSON.stringify([config({ command: 'format' })]))).toEqual([
      config({ command: 'format' }),
    ])
  })
})

describe('hook matcher', () => {
  it('matches tool names, pipe lists and file globs; turn events ignore matcher', () => {
    expect(hookMatches(config(), 'beforeToolCall', context)).toBe(true)
    expect(
      hookMatches(config({ matcher: 'write_file|edit_file' }), 'beforeToolCall', context),
    ).toBe(true)
    expect(
      hookMatches(
        config({ event: 'afterToolCall', matcher: 'src/*.ts' }),
        'afterToolCall',
        context,
      ),
    ).toBe(true)
    expect(
      hookMatches(
        config({ event: 'afterToolCall', matcher: 'test/*.ts' }),
        'afterToolCall',
        context,
      ),
    ).toBe(false)
    expect(hookMatches(config({ enabled: false }), 'beforeToolCall', context)).toBe(false)
    expect(hookMatches(config(), 'afterToolCall', context)).toBe(false)
    expect(
      hookMatches(config({ event: 'beforeTurn', matcher: 'edit_file' }), 'beforeTurn', context),
    ).toBe(false)
    expect(hookMatches(config({ event: 'beforeTurn' }), 'beforeTurn', context)).toBe(true)
  })
})

describe('decodeHookBytes', () => {
  it('decodes with TextDecoder and falls back when unavailable', () => {
    expect(decodeHookBytes(new Uint8Array([97, 98]))).toBe('ab')
    vi.stubGlobal('TextDecoder', undefined)
    try {
      expect(decodeHookBytes(new Uint8Array([97, 98]))).toBe('ab')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('HookBus', () => {
  it('allows by default and only denies on hook failure or JSON deny', async () => {
    const runner = vi.fn(async () => result({ stdout: '{"action":"allow"}' }))
    const bus = createHookBus({ configs: [config()], runner })
    await expect(bus.beforeToolCall(context, signal)).resolves.toEqual({
      action: 'allow',
      notes: [],
    })

    const failing = createHookBus({
      configs: [config({ command: 'exit 7' })],
      runner: async () => result({ ok: false, exitCode: 7, stderr: 'hook failed' }),
    })
    await expect(failing.beforeToolCall(context, signal)).resolves.toMatchObject({
      action: 'deny',
      reason: 'hook failed',
    })

    const denied = createHookBus({
      configs: [config()],
      runner: async () => result({ stdout: 'plain\n{"action":"deny","reason":"blocked"}' }),
    })
    await expect(denied.beforeToolCall(context, signal)).resolves.toMatchObject({
      action: 'deny',
      reason: 'blocked',
    })
  })

  it('skips unattended and nested hooks unless explicitly allowed', async () => {
    const runner = vi.fn(async () => result())
    const bus = createHookBus({ configs: [config()], runner })
    await bus.beforeToolCall({ ...context, unattended: true }, signal)
    expect(runner).not.toHaveBeenCalled()

    const allowed = createHookBus({
      configs: [config({ allowUnattended: true })],
      runner,
    })
    await allowed.beforeToolCall({ ...context, unattended: true }, signal)
    expect(runner).toHaveBeenCalledOnce()

    await bus.beforeToolCall({ ...context, depth: 1 }, signal)
    expect(runner).toHaveBeenCalledOnce()
  })

  it('after/turn hooks report notes but never deny and redact secrets', async () => {
    const bus = createHookBus({
      configs: [config({ event: 'afterToolCall', command: 'echo $KEY' })],
      runner: async () =>
        result({ ok: false, exitCode: 1, stderr: 'token sk-abc123 leaked', stdout: 'sk-abc123' }),
      redactOptions: { secrets: ['sk-abc123'] },
    })
    for (const event of ['afterToolCall', 'beforeTurn', 'afterTurn'] as const) {
      const busForEvent = createHookBus({
        configs: [config({ event, command: 'echo $KEY' })],
        runner: async () => result({ stderr: 'token sk-abc123 leaked' }),
        redactOptions: { secrets: ['sk-abc123'] },
      })
      const output =
        event === 'afterToolCall'
          ? await busForEvent.afterToolCall(context, signal)
          : event === 'beforeTurn'
            ? await busForEvent.beforeTurn(context, signal)
            : await busForEvent.afterTurn(context, signal)
      expect(output.notes.join(' ')).toContain('[REDACTED]')
      expect(output.notes.join(' ')).not.toContain('sk-abc123')
    }
    const failing = await bus.afterToolCall(context, signal)
    expect(failing.notes.join(' ')).toContain('[REDACTED]')
  })

  it('handles runner exceptions, skipped results and command fallbacks', async () => {
    const configs = [config({ event: 'afterToolCall', command: 'format' })]
    const bus = createHookBus({ configs, runner: async () => result() })
    expect(bus.configs()).toEqual(configs)

    const throwing = createHookBus({
      configs: [config()],
      runner: async () => {
        throw 'boom'
      },
    })
    await expect(throwing.beforeToolCall(context, signal)).resolves.toMatchObject({
      action: 'deny',
      reason: 'boom',
    })

    const throwingError = createHookBus({
      configs: [config()],
      runner: async () => {
        throw new Error('bad hook')
      },
    })
    await expect(throwingError.beforeToolCall(context, signal)).resolves.toMatchObject({
      action: 'deny',
      reason: 'bad hook',
    })

    const mismatched = createHookBus({
      configs: [config({ event: 'afterTurn' })],
      runner: async () => result({ stdout: 'should not run' }),
    })
    await expect(mismatched.beforeToolCall(context, signal)).resolves.toEqual({
      action: 'allow',
      notes: [],
    })

    const skipped = createHookBus({
      configs: [config()],
      runner: async () => result({ skipped: true }),
    })
    await expect(skipped.beforeToolCall(context, signal)).resolves.toEqual({
      action: 'allow',
      notes: [],
    })

    const failed = createHookBus({
      configs,
      runner: async () => result({ ok: false, exitCode: 2 }),
    })
    await expect(failed.afterToolCall(context, signal)).resolves.toEqual({
      notes: ['afterToolCall: Hook failed (afterToolCall).'],
    })

    const noOutput = createHookBus({ configs, runner: async () => result() })
    await expect(noOutput.afterToolCall(context, signal)).resolves.toEqual({
      notes: ['afterToolCall: format'],
    })

    const zeroExit = createHookBus({
      configs,
      runner: async () => result({ exitCode: 0 }),
    })
    await expect(zeroExit.afterToolCall(context, signal)).resolves.toEqual({
      notes: ['afterToolCall: format'],
    })

    const nonObjectDecision = createHookBus({
      configs: [config()],
      runner: async () => result({ stdout: 'null\n{"action":"allow","reason":123}' }),
    })
    await expect(nonObjectDecision.beforeToolCall(context, signal)).resolves.toEqual({
      action: 'allow',
      notes: [],
    })

    const noReason = createHookBus({
      configs: [config()],
      runner: async () => result({ stdout: '{"action":"deny"}' }),
    })
    await expect(noReason.beforeToolCall(context, signal)).resolves.toMatchObject({
      action: 'deny',
      reason: 'Hook denied this tool call.',
    })

    const denyNote = createHookBus({
      configs,
      runner: async () => result({ stdout: '{"action":"deny","reason":"note only"}' }),
    })
    await expect(denyNote.afterToolCall(context, signal)).resolves.toEqual({
      notes: ['afterToolCall: {"action":"deny","reason":"note only"}'],
    })
  })

  it('replaces configs at runtime without rerunning removed hooks', async () => {
    const runner = vi.fn(async () => result())
    const bus = createHookBus({
      configs: [config({ event: 'beforeTurn', command: 'echo old' })],
      runner,
    })
    await bus.beforeTurn(context, signal)
    expect(runner).toHaveBeenCalledTimes(1)
    bus.setConfigs([])
    await bus.beforeTurn(context, signal)
    expect(runner).toHaveBeenCalledTimes(1)
  })

  it('parses versioned object-map hooks config with Claude-style aliases and rejects unknown versions', () => {
    const parsed = parseHookConfigs(
      JSON.stringify({
        version: 1,
        hooks: {
          PreToolUse: [
            {
              id: 'protect-migrations',
              matcher: { tool: ['edit_file'], path: ['packages/storage/**'] },
              command: 'node check.mjs',
              timeoutMs: 10_000,
              sandbox: 'inherit',
            },
          ],
          PostToolUse: [{ command: 'pnpm format' }],
          Stop: [{ id: 'typecheck', command: 'pnpm typecheck', maxBlocksPerTurn: 2 }],
          SessionStart: [{ command: 'echo ready' }],
          UnknownEvent: [{ command: 'ignored' }],
          NotArray: 'ignored',
        },
      }),
    )
    expect(parsed).toEqual([
      {
        id: 'protect-migrations',
        event: 'beforeToolCall',
        matcher: { tool: ['edit_file'], path: ['packages/storage/**'] },
        command: 'node check.mjs',
        timeoutMs: 10_000,
        sandbox: 'inherit',
      },
      { event: 'afterToolCall', command: 'pnpm format' },
      { id: 'typecheck', event: 'stop', command: 'pnpm typecheck', maxBlocksPerTurn: 2 },
      { event: 'sessionStart', command: 'echo ready' },
    ])

    expect(parseHookConfigs(JSON.stringify({ version: 2, hooks: [] }))).toEqual([])
    expect(parseHookConfigs('null')).toEqual([])
    expect(parseHookConfigs(JSON.stringify(['bad', null, []]))).toEqual([])
  })

  it('matches structured object matcher with Windows/POSIX paths and commands, and respects applyToChildRuns', () => {
    const objHook = config({
      matcher: {
        tool: ['edit_file', 'write_file'],
        path: ['src/**/*.ts'],
        command: ['pnpm *'],
      },
    })
    expect(
      hookMatches(objHook, 'beforeToolCall', {
        ...context,
        filePath: '.\\src\\nested\\a.ts',
        commandText: 'pnpm test',
      }),
    ).toBe(true)
    const baseCtx: HookContext = { sessionId: 's1', workspacePath: '/work' }
    expect(
      hookMatches(objHook, 'beforeToolCall', {
        ...baseCtx,
        filePath: 'src/a.ts',
        commandText: 'pnpm test',
      }),
    ).toBe(false)
    expect(
      hookMatches(objHook, 'beforeToolCall', {
        ...baseCtx,
        toolName: 'edit_file',
        commandText: 'pnpm test',
      }),
    ).toBe(false)
    expect(
      hookMatches(objHook, 'beforeToolCall', {
        ...context,
        filePath: 'docs/a.md',
        commandText: 'pnpm test',
      }),
    ).toBe(false)
    expect(hookMatches(objHook, 'beforeToolCall', context)).toBe(false)
    expect(hookMatches(objHook, 'beforeToolCall', { ...context, commandText: 'npm test' })).toBe(
      false,
    )
    expect(
      hookMatches(config({ event: 'stop', matcher: { tool: ['edit_file'] } }), 'stop', context),
    ).toBe(false)
    expect(hookMatches(config({ event: 'stop' }), 'stop', { ...context, isChildRun: true })).toBe(
      false,
    )
    expect(
      hookMatches(config({ event: 'stop', applyToChildRuns: true }), 'stop', {
        ...context,
        isChildRun: true,
      }),
    ).toBe(true)
    expect(hookMatches(config({ matcher: '   ' }), 'beforeToolCall', context)).toBe(true)
    expect(
      hookMatches(config({ matcher: 'src\\*.ts' }), 'beforeToolCall', {
        ...context,
        filePath: 'src\\a.ts',
      }),
    ).toBe(true)
  })

  it('supports exit code 2 deterministic block, onError continue/block, JSON decision/additionalContext, stop, sessionStart and lifecycle events', async () => {
    const events: unknown[] = []
    const bus = createHookBus({
      configs: [
        config({ id: 'soft-err', onError: 'continue' }),
        config({ id: 'allow-ctx', scope: 'project' }),
        config({ id: 'block-code2', scope: 'project' }),
      ],
      runner: async ({ config: item }) => {
        if (item.id === 'soft-err') return result({ ok: false, exitCode: 1, stderr: 'warn only' })
        if (item.id === 'allow-ctx') {
          return result({ stdout: '{"decision":"allow","additionalContext":"extra info"}' })
        }
        return result({ ok: false, exitCode: 2, stderr: 'hard block' })
      },
      onEvent: (ev) => events.push(ev),
    })

    const gate = await bus.beforeToolCall(context, signal)
    expect(gate).toMatchObject({ action: 'deny', reason: 'hard block' })
    expect(gate.notes).toEqual([
      'beforeToolCall: warn only',
      'beforeToolCall: extra info',
      'beforeToolCall: hard block',
    ])
    expect(events.filter((e) => (e as { kind: string }).kind === 'started')).toHaveLength(3)
    expect(events.filter((e) => (e as { kind: string }).kind === 'finished')).toMatchObject([
      { hookId: 'soft-err', decision: 'error', exitCode: 1 },
      { hookId: 'allow-ctx', scope: 'project', decision: 'allow', reasonSummary: 'extra info' },
      { hookId: 'block-code2', scope: 'project', decision: 'block', exitCode: 2 },
    ])

    // stop hook: exit 2 blocks with maxBlocksPerTurn; default error fails open unless onError='block'
    const stopBus = createHookBus({
      configs: [
        config({ event: 'stop', id: 's-err', command: 'fail' }),
        config({ event: 'stop', id: 's-block', command: 'check', maxBlocksPerTurn: 3 }),
      ],
      runner: async ({ config: item }) =>
        item.id === 's-err'
          ? result({ ok: false, exitCode: 1, stderr: 'script bug' })
          : result({ ok: false, exitCode: 2, stderr: 'tests failing' }),
    })
    await expect(stopBus.stop(context, signal)).resolves.toMatchObject({
      action: 'block',
      reason: 'tests failing',
      maxBlocksPerTurn: 3,
    })

    const stopErrorBlock = createHookBus({
      configs: [config({ event: 'stop', onError: 'block' })],
      runner: async () => result({ ok: false, exitCode: 1, stderr: 'fatal' }),
    })
    await expect(stopErrorBlock.stop(context, signal)).resolves.toMatchObject({
      action: 'block',
      reason: 'fatal',
      maxBlocksPerTurn: 2,
    })

    const stopAllow = createHookBus({
      configs: [config({ event: 'stop' })],
      runner: async () => result({ stdout: '{"decision":"allow"}' }),
    })
    await expect(stopAllow.stop(context, signal)).resolves.toMatchObject({
      action: 'allow',
      maxBlocksPerTurn: 2,
    })

    const stopJsonBlock = createHookBus({
      configs: [config({ event: 'stop' })],
      runner: async () => result({ stdout: '{"decision":"block","reason":"lint failed"}' }),
    })
    await expect(stopJsonBlock.stop(context, signal)).resolves.toMatchObject({
      action: 'block',
      reason: 'lint failed',
    })

    const startBus = createHookBus({
      configs: [config({ event: 'sessionStart' })],
      runner: async () => result({ stdout: 'env ok' }),
    })
    await expect(startBus.sessionStart(context, signal)).resolves.toEqual({
      notes: ['sessionStart: env ok'],
    })

    // truncate very long reasonSummary in onEvent
    const longEvents: unknown[] = []
    const longBus = createHookBus({
      configs: [config()],
      runner: async () => result({ ok: false, exitCode: 2, stderr: 'x'.repeat(5_000) }),
      onEvent: (ev) => longEvents.push(ev),
    })
    await longBus.beforeToolCall(context, signal)
    const fin = longEvents.find((e) => (e as { kind: string }).kind === 'finished') as {
      reasonSummary?: string
    }
    expect(fin.reasonSummary?.length).toBe(4_096)
    expect(fin.reasonSummary?.endsWith('…')).toBe(true)

    // cover remaining matcher & decision branches
    expect(
      hookMatches(config({ matcher: { tool: ['read_file'] } }), 'beforeToolCall', context),
    ).toBe(false)
    expect(hookMatches(config({ matcher: {} }), 'beforeToolCall', context)).toBe(true)

    const emptyExit2 = createHookBus({
      configs: [config()],
      runner: async () => result({ ok: false, exitCode: 2 }),
      onEvent: () => undefined,
    })
    await expect(
      emptyExit2.beforeToolCall({ sessionId: 's1', workspacePath: '/work' }, signal),
    ).resolves.toMatchObject({ action: 'deny', reason: 'Hook blocked (beforeToolCall).' })

    const unknownDecision = createHookBus({
      configs: [config({ event: 'afterToolCall' })],
      runner: async () => result({ stdout: '{"decision":"maybe","additionalContext":"  "}' }),
    })
    await expect(unknownDecision.afterToolCall(context, signal)).resolves.toEqual({ notes: [] })

    const allowEmptyCtx = createHookBus({
      configs: [config()],
      runner: async () => result({ stdout: '{"decision":"allow","additionalContext":"  "}' }),
    })
    await expect(allowEmptyCtx.beforeToolCall(context, signal)).resolves.toEqual({
      action: 'allow',
      notes: [],
    })
  })
})
