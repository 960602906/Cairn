import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EventTypes, type UnsequencedEvent } from '@cairn/protocol'
import { createSessionFileState } from '@cairn/tools'
import {
  createHostHookBusForEndpoint,
  createHostHookEventEmitter,
  createHostToolPipelineHooks,
  createHostTurnHooks,
  MAX_SESSION_START_HOOK_CHARS,
} from './host-hooks.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-host-hooks-m14-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('host-hooks M14 H-04 extensions', () => {
  it('emits hook.started and hook.finished events via createHostHookEventEmitter', () => {
    const emitted: UnsequencedEvent[] = []
    const emit = createHostHookEventEmitter(
      (ev) => emitted.push(ev),
      's1',
      () => 'r1',
      () => 1234,
    )
    emit({
      kind: 'started',
      hookExecutionId: 'he1',
      hookId: 'check',
      eventName: 'beforeToolCall',
      scope: 'project',
      toolCallId: 'c1',
      toolName: 'edit_file',
    })
    emit({
      kind: 'finished',
      hookExecutionId: 'he1',
      hookId: 'check',
      eventName: 'beforeToolCall',
      scope: 'project',
      decision: 'block',
      durationMs: 10,
      exitCode: 2,
      reasonSummary: 'nope',
      toolCallId: 'c1',
      toolName: 'edit_file',
    })
    expect(emitted).toHaveLength(2)
    expect(emitted[0]?.type).toBe(EventTypes.HOOK_STARTED)
    expect(emitted[1]?.type).toBe(EventTypes.HOOK_FINISHED)
  })

  it('refreshes SessionFileState fingerprint when afterToolCall hook rewrites a file', async () => {
    const ws = tempDir()
    const file = path.join(ws, 'a.ts')
    writeFileSync(file, 'const x=1\n')
    const fileState = createSessionFileState()
    fileState.record(file, Buffer.from('const x=1\n'))
    const beforeFp = fileState.get(file)

    const bus = {
      configs: () => [],
      beforeToolCall: vi.fn(async () => ({ action: 'allow' as const, notes: [] })),
      afterToolCall: vi.fn(async () => {
        writeFileSync(file, 'const x = 1\n')
        return { notes: ['formatted'] }
      }),
      beforeTurn: vi.fn(async () => ({ notes: [] })),
      afterTurn: vi.fn(async () => ({ notes: [] })),
      stop: vi.fn(async () => ({ action: 'allow' as const, maxBlocksPerTurn: 2, notes: [] })),
      sessionStart: vi.fn(async () => ({ notes: [] })),
      setConfigs: vi.fn(),
    }

    const hooks = createHostToolPipelineHooks(
      bus,
      { sessionId: 's1', workspacePath: ws, unattended: false },
      fileState,
    )
    const res = await hooks.afterToolCall!({
      toolName: 'edit_file',
      input: { path: 'a.ts' },
      targets: { paths: ['a.ts'] },
      workspaceRoot: ws,
      signal: new AbortController().signal,
    })
    expect(res.changes).toHaveLength(1)
    expect(fileState.get(file)).not.toBe(beforeFp)
  })

  it('runs sessionStart once on first beforeTurn (bounded to 4KB) and wires beforeStop', async () => {
    const bus = {
      configs: () => [],
      beforeToolCall: vi.fn(async () => ({ action: 'allow' as const, notes: [] })),
      afterToolCall: vi.fn(async () => ({ notes: [] })),
      beforeTurn: vi.fn(async () => ({ notes: ['turn note'] })),
      afterTurn: vi.fn(async () => ({ notes: [] })),
      stop: vi.fn(async () => ({
        action: 'block' as const,
        reason: 'fix lint',
        maxBlocksPerTurn: 2,
        notes: [],
      })),
      sessionStart: vi.fn(async () => ({ notes: ['x'.repeat(MAX_SESSION_START_HOOK_CHARS + 50)] })),
      setConfigs: vi.fn(),
    }

    const turnHooks = createHostTurnHooks(
      bus,
      { sessionId: 's1', workspacePath: '/w', unattended: false },
      new AbortController().signal,
    )
    const first = await turnHooks.beforeTurn('t1')
    expect(bus.sessionStart).toHaveBeenCalledOnce()
    expect(first?.startsWith('x'.repeat(10))).toBe(true)
    expect(first).toContain('…\nturn note')

    const second = await turnHooks.beforeTurn('t2')
    expect(bus.sessionStart).toHaveBeenCalledOnce()
    expect(second).toBe('turn note')

    await expect(turnHooks.beforeStop('t2')).resolves.toMatchObject({
      action: 'block',
      reason: 'fix lint',
    })

    // minimal event fields + short sessionStart note + createHostHookBusForEndpoint with/without credential
    const minimalEvents: UnsequencedEvent[] = []
    const minimalEmit = createHostHookEventEmitter(
      (ev) => minimalEvents.push(ev),
      's1',
      () => 'r1',
      () => 1,
    )
    minimalEmit({
      kind: 'started',
      hookExecutionId: 'm1',
      hookId: 'h',
      eventName: 'sessionStart',
      scope: 'global',
    })
    minimalEmit({
      kind: 'finished',
      hookExecutionId: 'm1',
      hookId: 'h',
      eventName: 'sessionStart',
      scope: 'global',
      decision: 'allow',
      durationMs: 1,
    })
    expect(minimalEvents).toHaveLength(2)

    const shortTurnHooks = createHostTurnHooks(
      {
        ...bus,
        sessionStart: vi.fn(async () => ({ notes: ['short start'] })),
        beforeTurn: vi.fn(async () => ({ notes: [] })),
        setConfigs: vi.fn(),
      },
      { sessionId: 's1', workspacePath: '/w', unattended: false },
      new AbortController().signal,
    )
    expect(await shortTurnHooks.beforeTurn('t1')).toBe('short start')
    expect(await shortTurnHooks.beforeTurn('t2')).toBeUndefined()

    const noHookBus = await createHostHookBusForEndpoint(
      {
        sessionId: 's1',
        workspacePath: '/w',
        mode: 'interactive',
        hooks: [],
      },
      undefined,
      () => undefined,
      () => 'r1',
      () => 1,
    )
    expect(noHookBus).toBeUndefined()

    const withCredBus = await createHostHookBusForEndpoint(
      {
        sessionId: 's1',
        workspacePath: '/w',
        mode: 'interactive',
        hooks: [{ event: 'sessionStart', command: 'echo ok' }],
        credential: { apiKey: 'sk-test' },
      },
      undefined,
      () => undefined,
      () => 'r1',
      () => 1,
    )
    expect(withCredBus).toBeDefined()
  })
})
