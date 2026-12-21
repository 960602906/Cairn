/**
 * 主进程生命周期 Hook 试运行执行器（M14 H-03）。
 *
 * 复用 `@cairn/shell` 的跨平台 Shell 选择与进程树超时终止；环境变量严格脱敏，
 * 不向子进程传入模型 API Key，并对输出执行 `redact` 与体积截断。
 */
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import { redact } from '@cairn/core'
import type { HookDecision, HookEvent, HooksTestResult, ShellPreference } from '@cairn/protocol'
import { runCommand, selectShell, type ShellInfo } from '@cairn/shell'

export const DEFAULT_MAIN_HOOK_TIMEOUT_MS = 15_000
export const MAX_HOOK_STDOUT_CHARS = 8_192
export const MAX_HOOK_STDERR_CHARS = 4_096

export interface RunHookTestInput {
  readonly workspacePath: string
  readonly event: HookEvent
  readonly command: string
  readonly timeoutMs?: number | undefined
  readonly toolName?: string | undefined
  readonly filePath?: string | undefined
  readonly shellPreference?: ShellPreference | undefined
  readonly secrets?: readonly string[] | undefined
  readonly signal?: AbortSignal | undefined
  readonly selectShellImpl?: ((preference: ShellPreference) => Promise<ShellInfo>) | undefined
  readonly runCommandImpl?: typeof runCommand | undefined
}

function truncateText(text: string, maxChars: number): string {
  return text.length <= maxChars ? text : `${text.slice(0, maxChars - 1)}…`
}

function normalizeWorkspaceFile(workspacePath: string, rawPath?: string): string | undefined {
  if (rawPath === undefined || rawPath.trim() === '') return undefined
  const absolute = resolve(workspacePath, rawPath)
  const rel = relative(workspacePath, absolute)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  return rel.split(sep).join('/')
}

function parseJsonDecision(stdout: string): { decision?: HookDecision; reason?: string } {
  const lines = stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed: unknown = JSON.parse(lines[i]!)
      if (parsed === null || typeof parsed !== 'object') continue
      const record = parsed as { action?: unknown; decision?: unknown; reason?: unknown }
      const raw = record.decision ?? record.action
      const decision: HookDecision | undefined =
        raw === 'allow' ? 'allow' : raw === 'block' || raw === 'deny' ? 'block' : undefined
      const reason = typeof record.reason === 'string' ? record.reason : undefined
      return {
        ...(decision === undefined ? {} : { decision }),
        ...(reason === undefined ? {} : { reason }),
      }
    } catch {
      // 非 JSON 行忽略
    }
  }
  return {}
}

export async function runHookTestCommand(input: RunHookTestInput): Promise<HooksTestResult> {
  const sanitize = (value: string): string =>
    String(
      redact(value, {
        homeDirs: [homedir()],
        ...(input.secrets === undefined ? {} : { secrets: input.secrets }),
      }),
    )

  const select = input.selectShellImpl ?? ((preference) => selectShell({ preference }))
  const exec = input.runCommandImpl ?? runCommand
  const shell = await select(input.shellPreference ?? 'auto')
  const safeFile = normalizeWorkspaceFile(input.workspacePath, input.filePath)
  const timeoutMs = Math.max(
    100,
    Math.min(120_000, input.timeoutMs ?? DEFAULT_MAIN_HOOK_TIMEOUT_MS),
  )

  const res = await exec(shell, input.command, {
    cwd: input.workspacePath,
    timeoutMs,
    ...(input.signal === undefined ? {} : { signal: input.signal }),
    extraEnv: {
      CAIRN_HOOK_EVENT: input.event,
      CAIRN_HOOK_DEPTH: '1',
      CAIRN_WORKSPACE: input.workspacePath,
      ...(input.toolName === undefined ? {} : { CAIRN_HOOK_TOOL: input.toolName }),
      ...(safeFile === undefined ? {} : { CAIRN_HOOK_FILE_PATH: safeFile }),
    },
  })

  const stdout = truncateText(sanitize(res.stdout), MAX_HOOK_STDOUT_CHARS)
  const rawStderr = res.timedOut ? 'Hook timed out.' : res.aborted ? 'Hook aborted.' : res.stderr
  const stderr = truncateText(sanitize(rawStderr), MAX_HOOK_STDERR_CHARS)

  if (res.timedOut || res.aborted) {
    return {
      ok: false,
      decision: 'error',
      ...(res.exitCode === null ? {} : { exitCode: res.exitCode }),
      stdout,
      stderr,
      durationMs: res.durationMs,
      reasonSummary: stderr,
    }
  }

  if (res.exitCode === 2) {
    const reasonSummary = (stderr || stdout || `Hook blocked (${input.event}).`).slice(0, 4_096)
    return {
      ok: false,
      decision: 'block',
      exitCode: 2,
      stdout,
      stderr,
      durationMs: res.durationMs,
      reasonSummary,
    }
  }

  if (res.exitCode !== 0) {
    const reasonSummary = (stderr || stdout || `Hook failed (${input.event}).`).slice(0, 4_096)
    return {
      ok: false,
      decision: 'error',
      ...(res.exitCode === null ? {} : { exitCode: res.exitCode }),
      stdout,
      stderr,
      durationMs: res.durationMs,
      reasonSummary,
    }
  }

  const parsed = parseJsonDecision(stdout)
  const decision: HookDecision = parsed.decision ?? 'allow'
  const reasonSummary = parsed.reason ?? (stdout.trim() || undefined)
  return {
    ok: decision !== 'block',
    decision,
    exitCode: 0,
    stdout,
    stderr,
    durationMs: res.durationMs,
    ...(reasonSummary === undefined ? {} : { reasonSummary: reasonSummary.slice(0, 4_096) }),
  }
}
