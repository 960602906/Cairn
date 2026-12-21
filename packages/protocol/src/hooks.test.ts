import { describe, expect, it } from 'vitest'
import {
  HookAgentList,
  HookConfigSchema,
  HookPatchInput,
  HookSettingsView,
  HookSourceSchema,
  HookWriteInput,
} from './hooks.js'

describe('hooks protocol schema（M13-04）', () => {
  it('parses valid hook configs and rejects invalid ones', () => {
    expect(
      HookConfigSchema.parse({
        event: 'beforeToolCall',
        command: 'echo ok',
        matcher: 'write_file|*.ts',
        timeoutMs: 500,
        allowUnattended: true,
        enabled: true,
      }),
    ).toMatchObject({ event: 'beforeToolCall', command: 'echo ok' })
    expect(HookConfigSchema.safeParse({ event: 'unknown', command: 'x' }).success).toBe(false)
    expect(HookConfigSchema.safeParse({ event: 'beforeTurn', command: '' }).success).toBe(false)
  })

  it('requires at least one change field on hook patch input', () => {
    expect(
      HookPatchInput.safeParse({ hookId: 'global:1', fingerprint: 'abc', command: 'echo' }).success,
    ).toBe(true)
    expect(
      HookPatchInput.safeParse({
        hookId: 'global:1',
        fingerprint: 'abc',
        matcher: 'run_command',
      }).success,
    ).toBe(true)
    expect(HookPatchInput.safeParse({ hookId: 'global:1', fingerprint: 'abc' }).success).toBe(false)
  })

  it('accepts stop, sessionStart, and object-shaped matchers', () => {
    expect(
      HookConfigSchema.parse({
        event: 'stop',
        command: 'node stop.js',
        matcher: { tool: ['edit_file'] },
        maxBlocksPerTurn: 2,
      }).event,
    ).toBe('stop')
    expect(HookConfigSchema.parse({ event: 'sessionStart', command: 'echo boot' }).event).toBe(
      'sessionStart',
    )
  })

  it('validates agent hook admin and settings views', () => {
    HookWriteInput.parse({ source: 'project', event: 'afterTurn', command: 'notify' })
    expect(
      HookWriteInput.safeParse({ source: 'project', event: 'afterTurn', command: '' }).success,
    ).toBe(false)
    HookAgentList.parse({ hooks: [], skipped: [], projectHooksLoaded: true })
    HookSettingsView.parse({ groups: [] })
  })

  it('parses hook sources for read-only settings display', () => {
    expect(
      HookSourceSchema.parse({
        source: 'project',
        path: '/p/.cairn/hooks.json',
        hooks: [{ event: 'afterTurn', command: 'echo done' }],
      }).source,
    ).toBe('project')
    expect(HookSourceSchema.safeParse({ source: 'other', path: '/x', hooks: [] }).success).toBe(
      false,
    )
  })
})
