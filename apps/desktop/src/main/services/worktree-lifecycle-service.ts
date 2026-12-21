/**
 * Worktree 生命周期初始化与清理编排服务（M15-04）。
 *
 * 独立于 796 行的 `workspace-service.ts`：负责解析 `<project>/.cairn/worktree.json`、
 * 校验 SHA-256 哈希信任门控、安全复制 `copyFiles`、在 `@cairn/shell` 中执行 `setupCommand` /
 * `teardownCommand`，并向渲染层推送阶段状态变更。
 */
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { redact } from '@cairn/core'
import {
  RpcError,
  WORKTREE_CONFIG_REL_PATH,
  WORKTREE_DEFAULT_TIMEOUT_MS,
  WORKTREE_MAX_COPY_FILES,
  WORKTREE_MAX_COPY_FILE_BYTES,
  WORKTREE_MAX_COPY_TOTAL_BYTES,
  WORKTREE_MAX_TIMEOUT_MS,
  WORKTREE_TEARDOWN_MAX_TIMEOUT_MS,
  WorktreeConfigSchema,
  type ShellPreference,
  type WorktreeConfig,
  type WorktreeLifecycleState,
  type WorktreeScriptStatusResult,
  type WorktreeScriptTrustStatus,
} from '@cairn/protocol'
import { runCommand, selectShell, type ShellInfo } from '@cairn/shell'
import type { Storage } from '@cairn/storage'

const MAX_OUTPUT_CHARS = 10_000

export interface WorktreeLifecycleServiceOptions {
  readonly storage: Pick<Storage, 'projects' | 'sessions'> &
    Partial<Pick<Storage, 'projectWorktreeScriptTrust'>>
  readonly isSafeMode?: () => boolean
  readonly isProjectTrusted?: (projectId: string) => boolean
  readonly shellPreference?: () => ShellPreference
  readonly secrets?: () => readonly string[]
  readonly now?: () => number
  readonly onStateChange?: (state: WorktreeLifecycleState) => void
  readonly onError?: (error: unknown) => void
  readonly selectShellImpl?: (preference: ShellPreference) => Promise<ShellInfo>
  readonly runCommandImpl?: typeof runCommand
}

export interface WorktreeLifecycleService {
  getStatus(params: {
    readonly projectId: string
    readonly sessionId?: string | undefined
  }): WorktreeScriptStatusResult
  trust(params: { readonly projectId: string; readonly sha256: string }): {
    readonly ok: true
    readonly trustStatus: WorktreeScriptTrustStatus
  }
  revoke(params: { readonly projectId: string }): {
    readonly ok: true
    readonly trustStatus: WorktreeScriptTrustStatus
  }
  retry(sessionId: string): Promise<WorktreeLifecycleState>
  onWorktreeCreated(input: {
    readonly sessionId: string
    readonly projectId: string
    readonly projectPath: string
    readonly worktreePath: string
    readonly unattended?: boolean | undefined
  }): Promise<WorktreeLifecycleState>
  runTeardown(input: {
    readonly projectId: string
    readonly projectPath: string
    readonly worktreePath: string
  }): Promise<void>
  getSessionState(sessionId: string): WorktreeLifecycleState | undefined
  clearSessionState(sessionId: string): void
}

interface ParsedWorktreeConfig {
  readonly path: string
  readonly exists: boolean
  readonly sha256?: string
  readonly config?: WorktreeConfig
  readonly parseError?: string
}

function readWorktreeConfig(projectPath: string): ParsedWorktreeConfig {
  const fullPath = join(projectPath, WORKTREE_CONFIG_REL_PATH)
  if (!existsSync(fullPath)) return { path: fullPath, exists: false }
  let raw: Buffer
  try {
    raw = readFileSync(fullPath)
  } catch (err) {
    return { path: fullPath, exists: true, parseError: String(err).slice(0, 480) }
  }
  const sha256 = createHash('sha256').update(raw).digest('hex')
  let json: unknown
  try {
    json = JSON.parse(raw.toString('utf8'))
  } catch (err) {
    return { path: fullPath, exists: true, sha256, parseError: String(err).slice(0, 480) }
  }
  const parsed = WorktreeConfigSchema.safeParse(json)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const msg = issue ? `${issue.path.join('.') || 'root'}: ${issue.message}` : 'invalid schema'
    return { path: fullPath, exists: true, sha256, parseError: msg.slice(0, 480) }
  }
  return { path: fullPath, exists: true, sha256, config: parsed.data }
}

/** 校验单条 `copyFiles` 相对路径并在无符号链接逃逸的前提下复制。 */
export function copyWorktreeFiles(
  projectPath: string,
  worktreePath: string,
  copyFiles: readonly string[],
): string[] {
  if (copyFiles.length > WORKTREE_MAX_COPY_FILES) {
    throw new Error(`copyFiles exceeds maximum of ${WORKTREE_MAX_COPY_FILES} files`)
  }
  const rootAbs = resolve(projectPath)
  const destRootAbs = resolve(worktreePath)
  let totalBytes = 0
  const copied: string[] = []

  for (const rawEntry of copyFiles) {
    const entry = rawEntry.trim()
    if (entry === '' || entry.includes('\0') || isAbsolute(entry) || /^[a-zA-Z]:/.test(entry)) {
      throw new Error(`Invalid copyFiles path: ${rawEntry}`)
    }
    const normalized = entry.replace(/\\/g, '/')
    const segments = normalized.split('/').filter((s) => s !== '' && s !== '.')
    if (segments.length === 0 || segments.some((s) => s === '..')) {
      throw new Error(`Path traversal rejected in copyFiles: ${rawEntry}`)
    }

    const srcAbs = resolve(rootAbs, ...segments)
    const relFromRoot = relative(rootAbs, srcAbs)

    // 逐段检查 lstat，拒绝路径中任何符号链接逃逸
    let cursor = rootAbs
    for (const seg of segments) {
      cursor = join(cursor, seg)
      if (!existsSync(cursor)) {
        throw new Error(`Source file not found: ${entry}`)
      }
      const st = lstatSync(cursor)
      if (st.isSymbolicLink()) {
        throw new Error(`Symlink rejected in copyFiles: ${entry}`)
      }
    }

    const fileStat = lstatSync(srcAbs)
    if (!fileStat.isFile()) {
      throw new Error(`copyFiles entry must be a regular file: ${entry}`)
    }
    if (fileStat.size > WORKTREE_MAX_COPY_FILE_BYTES) {
      throw new Error(`File exceeds 5MB limit: ${entry}`)
    }
    totalBytes += fileStat.size
    if (totalBytes > WORKTREE_MAX_COPY_TOTAL_BYTES) {
      throw new Error('Total copyFiles size exceeds 20MB limit')
    }

    const destAbs = resolve(destRootAbs, ...segments)
    mkdirSync(dirname(destAbs), { recursive: true })
    copyFileSync(srcAbs, destAbs)
    copied.push(relFromRoot.split(sep).join('/'))
  }

  return copied
}

function truncateOutput(text: string, secrets: readonly string[]): string {
  const cleaned = String(
    redact(text, {
      homeDirs: [homedir()],
      ...(secrets.length > 0 ? { secrets } : {}),
    }),
  )
  return cleaned.length <= MAX_OUTPUT_CHARS ? cleaned : `${cleaned.slice(0, MAX_OUTPUT_CHARS - 1)}…`
}

export function createWorktreeLifecycleService(
  options: WorktreeLifecycleServiceOptions,
): WorktreeLifecycleService {
  const now = options.now ?? (() => Date.now())
  const states = new Map<string, WorktreeLifecycleState>()

  const emit = (state: WorktreeLifecycleState): WorktreeLifecycleState => {
    states.set(state.sessionId, state)
    options.onStateChange?.(state)
    return state
  }

  const resolveTrust = (
    projectId: string,
    parsed: ParsedWorktreeConfig,
  ): { trustStatus: WorktreeScriptTrustStatus; trustedSha256?: string } => {
    if (!parsed.exists || !parsed.sha256) return { trustStatus: 'none' }
    const store = options.storage.projectWorktreeScriptTrust
    if (!store) {
      return { trustStatus: options.isProjectTrusted?.(projectId) ? 'trusted' : 'untrusted' }
    }
    const record = store.get(projectId, WORKTREE_CONFIG_REL_PATH)
    if (!record || record.status !== 'trusted') return { trustStatus: 'untrusted' }
    if (record.sha256 !== parsed.sha256) {
      return { trustStatus: 'hash_changed', trustedSha256: record.sha256 }
    }
    return { trustStatus: 'trusted', trustedSha256: record.sha256 }
  }

  const executeCommand = async (
    command: string,
    cwd: string,
    projectPath: string,
    phase: 'setup' | 'teardown',
    timeoutMs: number,
  ) => {
    const select = options.selectShellImpl ?? ((preference) => selectShell({ preference }))
    const exec = options.runCommandImpl ?? runCommand
    const shell = await select(options.shellPreference?.() ?? 'auto')
    return exec(shell, command, {
      cwd,
      timeoutMs,
      extraEnv: {
        CAIRN_WORKTREE_PHASE: phase,
        CAIRN_WORKSPACE: cwd,
        CAIRN_PROJECT_ROOT: projectPath,
      },
    })
  }

  const onWorktreeCreated: WorktreeLifecycleService['onWorktreeCreated'] = async (input) => {
    const { sessionId, projectId, projectPath, worktreePath } = input
    if (options.isSafeMode?.()) {
      return emit({ sessionId, projectId, stage: 'skipped_safe_mode', updatedAt: now() })
    }
    const parsed = readWorktreeConfig(projectPath)
    if (!parsed.exists) {
      return emit({ sessionId, projectId, stage: 'ready', updatedAt: now() })
    }
    if (parsed.parseError || !parsed.config || !parsed.sha256) {
      return emit({
        sessionId,
        projectId,
        stage: 'failed',
        error: parsed.parseError ?? 'Invalid .cairn/worktree.json',
        ...(parsed.sha256 ? { sha256: parsed.sha256 } : {}),
        updatedAt: now(),
      })
    }

    const projectTrusted = options.isProjectTrusted ? options.isProjectTrusted(projectId) : true
    const { trustStatus } = resolveTrust(projectId, parsed)
    if (!projectTrusted || trustStatus !== 'trusted') {
      return emit({
        sessionId,
        projectId,
        stage: 'skipped_untrusted',
        sha256: parsed.sha256,
        updatedAt: now(),
      })
    }

    const copiedFiles: string[] = []
    try {
      if (parsed.config.copyFiles && parsed.config.copyFiles.length > 0) {
        emit({ sessionId, projectId, stage: 'copying', sha256: parsed.sha256, updatedAt: now() })
        copiedFiles.push(...copyWorktreeFiles(projectPath, worktreePath, parsed.config.copyFiles))
      }

      if (parsed.config.setupCommand) {
        emit({
          sessionId,
          projectId,
          stage: 'running_setup',
          ...(copiedFiles.length > 0 ? { copiedFiles } : {}),
          sha256: parsed.sha256,
          updatedAt: now(),
        })
        const timeoutMs = Math.max(
          1_000,
          Math.min(WORKTREE_MAX_TIMEOUT_MS, parsed.config.timeoutMs ?? WORKTREE_DEFAULT_TIMEOUT_MS),
        )
        const res = await executeCommand(
          parsed.config.setupCommand,
          worktreePath,
          projectPath,
          'setup',
          timeoutMs,
        )
        const combinedOutput = [res.stdout, res.stderr].filter((s) => s.trim() !== '').join('\n')
        const output = truncateOutput(combinedOutput, options.secrets?.() ?? [])
        if (res.timedOut || res.exitCode !== 0) {
          return emit({
            sessionId,
            projectId,
            stage: 'failed',
            ...(copiedFiles.length > 0 ? { copiedFiles } : {}),
            ...(output ? { output } : {}),
            error: res.timedOut
              ? `Setup script timed out after ${timeoutMs}ms`
              : `Setup script exited with code ${res.exitCode ?? 'unknown'}`,
            sha256: parsed.sha256,
            updatedAt: now(),
          })
        }
        return emit({
          sessionId,
          projectId,
          stage: 'ready',
          ...(copiedFiles.length > 0 ? { copiedFiles } : {}),
          ...(output ? { output } : {}),
          sha256: parsed.sha256,
          updatedAt: now(),
        })
      }

      return emit({
        sessionId,
        projectId,
        stage: 'ready',
        ...(copiedFiles.length > 0 ? { copiedFiles } : {}),
        sha256: parsed.sha256,
        updatedAt: now(),
      })
    } catch (err) {
      return emit({
        sessionId,
        projectId,
        stage: 'failed',
        ...(copiedFiles.length > 0 ? { copiedFiles } : {}),
        error: err instanceof Error ? err.message : String(err),
        sha256: parsed.sha256,
        updatedAt: now(),
      })
    }
  }

  return {
    getStatus({ projectId, sessionId }) {
      const project = options.storage.projects.get(projectId)
      if (!project) throw new RpcError('project.not_found', { projectId })
      const parsed = readWorktreeConfig(project.path)
      const { trustStatus, trustedSha256 } = resolveTrust(projectId, parsed)
      const sessionState = sessionId ? states.get(sessionId) : undefined
      return {
        safeMode: options.isSafeMode?.() ?? false,
        path: parsed.path,
        relPath: WORKTREE_CONFIG_REL_PATH,
        ...(parsed.sha256 ? { sha256: parsed.sha256 } : {}),
        ...(trustedSha256 ? { trustedSha256 } : {}),
        trustStatus,
        ...(parsed.config ? { config: parsed.config } : {}),
        ...(parsed.parseError ? { parseError: parsed.parseError } : {}),
        ...(sessionState ? { sessionState } : {}),
      }
    },

    trust({ projectId, sha256 }) {
      const store = options.storage.projectWorktreeScriptTrust
      if (!store) throw new RpcError('worktree.unavailable')
      const project = options.storage.projects.get(projectId)
      if (!project) throw new RpcError('project.not_found', { projectId })
      const parsed = readWorktreeConfig(project.path)
      if (!parsed.exists || !parsed.sha256 || parsed.sha256 !== sha256) {
        throw new RpcError('worktree.hash_mismatch', { projectId })
      }
      store.set({
        projectId,
        configRelPath: WORKTREE_CONFIG_REL_PATH,
        sha256,
        status: 'trusted',
      })
      return { ok: true, trustStatus: 'trusted' }
    },

    revoke({ projectId }) {
      const store = options.storage.projectWorktreeScriptTrust
      if (!store) throw new RpcError('worktree.unavailable')
      store.revoke(projectId, WORKTREE_CONFIG_REL_PATH)
      return { ok: true, trustStatus: 'untrusted' }
    },

    async retry(sessionId) {
      const session = options.storage.sessions.get(sessionId)
      if (!session) throw new RpcError('session.not_found', { sessionId })
      if (session.workspacePath === session.projectPath) {
        throw new RpcError('worktree.not_isolated', { sessionId })
      }
      return onWorktreeCreated({
        sessionId,
        projectId: session.projectId,
        projectPath: session.projectPath,
        worktreePath: session.workspacePath,
      })
    },

    onWorktreeCreated,

    async runTeardown({ projectId, projectPath, worktreePath }) {
      if (options.isSafeMode?.()) return
      const parsed = readWorktreeConfig(projectPath)
      if (!parsed.exists || !parsed.config?.teardownCommand || !parsed.sha256) return
      const projectTrusted = options.isProjectTrusted ? options.isProjectTrusted(projectId) : true
      const { trustStatus } = resolveTrust(projectId, parsed)
      if (!projectTrusted || trustStatus !== 'trusted') return
      const timeoutMs = Math.min(
        WORKTREE_TEARDOWN_MAX_TIMEOUT_MS,
        parsed.config.timeoutMs ?? WORKTREE_TEARDOWN_MAX_TIMEOUT_MS,
      )
      try {
        await executeCommand(
          parsed.config.teardownCommand,
          worktreePath,
          projectPath,
          'teardown',
          timeoutMs,
        )
      } catch (err) {
        options.onError?.(err)
      }
    },

    getSessionState(sessionId) {
      return states.get(sessionId)
    },

    clearSessionState(sessionId) {
      states.delete(sessionId)
    },
  }
}
