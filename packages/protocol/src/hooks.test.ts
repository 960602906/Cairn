import { describe, expect, it } from 'vitest'
import { HookConfigSchema, HookPatchInput, HookSourceSchema } from './hooks.js'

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
