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
})
