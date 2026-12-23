import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ShellInfo } from '@cairn/shell'
import { runHookTestCommand } from './hook-runner.js'

const dirs: string[] = []
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-hook-runner-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const fakeShell: ShellInfo = {
  kind: 'sh',
  executable: '/bin/sh',
  args: ['-c'],
} as unknown as ShellInfo

describe('hook-runner (M14 H-03)', () => {
  it('passes sanitized env, normalizes workspace file path, and parses exit 0 / JSON decisions', async () => {
    const ws = tempDir()
    const runCommandImpl = vi.fn(async () => ({
      exitCode: 0,
      stdout: 'info\n{"decision":"block","reason":"secret sk-secret123 blocked"}',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 12,
    }))

    const blocked = await runHookTestCommand({
      workspacePath: ws,
      event: 'beforeToolCall',
      command: 'echo check',
      toolName: 'edit_file',
      filePath: 'src/a.ts',
      secrets: ['sk-secret123'],
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })

    expect(runCommandImpl).toHaveBeenCalledWith(
      fakeShell,
      'echo check',
      expect.objectContaining({
        cwd: ws,
        extraEnv: expect.objectContaining({
          CAIRN_HOOK_EVENT: 'beforeToolCall',
          CAIRN_HOOK_DEPTH: '1',
          CAIRN_WORKSPACE: ws,
          CAIRN_HOOK_TOOL: 'edit_file',
          CAIRN_HOOK_FILE_PATH: 'src/a.ts',
        }),
      }),
    )
    expect(blocked).toMatchObject({
      ok: false,
      decision: 'block',
      exitCode: 0,
    })
    expect(blocked.reasonSummary).toContain('[REDACTED]')
    expect(blocked.reasonSummary).not.toContain('sk-secret123')

    // rejects paths escaping workspace
    runCommandImpl.mockResolvedValueOnce({
      exitCode: 0,
      stdout: '{"action":"allow","reason":"ok"}',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 5,
    })
    const escaped = await runHookTestCommand({
      workspacePath: ws,
      event: 'afterToolCall',
      command: 'echo ok',
      filePath: '../outside.ts',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(escaped).toMatchObject({ ok: true, decision: 'allow', reasonSummary: 'ok' })
    const lastCallEnv = (
      runCommandImpl.mock.calls[1] as unknown as [
        unknown,
        unknown,
        { extraEnv: Record<string, string> },
      ]
    )[2].extraEnv
    expect(lastCallEnv.CAIRN_HOOK_FILE_PATH).toBeUndefined()
  })

  it('handles exit code 2 block, non-zero error, timeout, abort, and truncation', async () => {
    const ws = tempDir()
    const runCommandImpl = vi.fn()

    runCommandImpl.mockResolvedValueOnce({
      exitCode: 2,
      stdout: '',
      stderr: 'x'.repeat(5_000),
      timedOut: false,
      aborted: false,
      durationMs: 8,
    })
    const exit2 = await runHookTestCommand({
      workspacePath: ws,
      event: 'stop',
      command: 'exit 2',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(exit2.ok).toBe(false)
    expect(exit2.decision).toBe('block')
    expect(exit2.exitCode).toBe(2)
    expect(exit2.stderr.length).toBe(4_096)

    runCommandImpl.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'crash',
      timedOut: false,
      aborted: false,
      durationMs: 3,
    })
    const err = await runHookTestCommand({
      workspacePath: ws,
      event: 'beforeToolCall',
      command: 'exit 1',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(err).toMatchObject({ ok: false, decision: 'error', exitCode: 1, reasonSummary: 'crash' })

    runCommandImpl.mockResolvedValueOnce({
      exitCode: 1,
      stdout: '',
      stderr: 'slow',
      timedOut: true,
      aborted: false,
      durationMs: 100,
    })
    const timedOut = await runHookTestCommand({
      workspacePath: ws,
      event: 'beforeToolCall',
      command: 'sleep 9',
      timeoutMs: 100,
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(timedOut).toMatchObject({
      ok: false,
      decision: 'error',
      exitCode: 1,
      stderr: 'Hook timed out.',
      reasonSummary: 'Hook timed out.',
    })

    runCommandImpl.mockResolvedValueOnce({
      exitCode: 3,
      stdout: '',
      stderr: 'stopped',
      timedOut: false,
      aborted: true,
      durationMs: 10,
    })
    const aborted = await runHookTestCommand({
      workspacePath: ws,
      event: 'beforeToolCall',
      command: 'sleep 9',
      signal: new AbortController().signal,
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(aborted).toMatchObject({
      ok: false,
      decision: 'error',
      exitCode: 3,
      stderr: 'Hook aborted.',
    })

    // plain stdout, empty stdout, non-object JSON, empty exit 2 / exit 1
    runCommandImpl.mockResolvedValueOnce({
      exitCode: 0,
      stdout: 'null\n{"decision":"other"}\nplain text',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 2,
    })
    const plain = await runHookTestCommand({
      workspacePath: ws,
      event: 'afterTurn',
      command: 'echo plain',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(plain).toMatchObject({ ok: true, decision: 'allow' })

    runCommandImpl.mockResolvedValueOnce({
      exitCode: 0,
      stdout: '   ',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    const emptyOk = await runHookTestCommand({
      workspacePath: ws,
      event: 'afterTurn',
      command: 'true',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(emptyOk.reasonSummary).toBeUndefined()

    runCommandImpl.mockResolvedValueOnce({
      exitCode: 2,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    const emptyExit2 = await runHookTestCommand({
      workspacePath: ws,
      event: 'stop',
      command: 'exit 2',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(emptyExit2.reasonSummary).toBe('Hook blocked (stop).')

    runCommandImpl.mockResolvedValueOnce({
      exitCode: null,
      stdout: '',
      stderr: '',
      timedOut: false,
      aborted: false,
      durationMs: 1,
    })
    const nullExit = await runHookTestCommand({
      workspacePath: ws,
      event: 'stop',
      command: 'kill',
      selectShellImpl: async () => fakeShell,
      runCommandImpl: runCommandImpl as never,
    })
    expect(nullExit).toMatchObject({
      ok: false,
      decision: 'error',
      reasonSummary: 'Hook failed (stop).',
    })

    // real shell smoke (exercises default selectShell + runCommand)
    const real = await runHookTestCommand({
      workspacePath: ws,
      event: 'sessionStart',
      command: 'echo hi',
    })
    expect(real.ok).toBe(true)
    expect(real.stdout.trim()).toBe('hi')
  })
})
