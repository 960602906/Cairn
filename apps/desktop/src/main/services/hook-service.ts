/**
 * 用户生命周期 Hooks 配置与哈希信任服务（ADR-0069，M13-04 + M14 H-03）。
 *
 * - 全局配置位于应用数据根目录的 `hooks.json`，始终受信任；
 * - 项目配置位于当前工作区的 `.cairn/hooks.json`，按原始字节 SHA-256 校验显式信任：
 *   - 若未配置 `projectHookTrust` 仓储（旧单测桩），回退到 `workspaceTrust.isTrusted`；
 *   - 配置 `projectHookTrust` 后，必须存在匹配当前 `sha256` 的 `status === 'trusted'` 记录
 *     且未处于安全模式，任意 1 字节改动均自动失效（`trustStatus = 'changed'`）。
 */
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseHookConfigs, type HookConfig, type HookSource } from '@cairn/core'
import {
  RpcError,
  type HookEvent,
  type HooksStatusResult,
  type HooksTestResult,
  type HookTrustStatus,
} from '@cairn/protocol'
import type { Storage } from '@cairn/storage'
import { runHookTestCommand, type RunHookTestInput } from './hook-runner.js'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

/** 单个 hooks.json 的体积上限，防止读取异常大的文件。 */
export const MAX_HOOKS_FILE_BYTES = 256 * 1024
export const DEFAULT_PROJECT_HOOKS_REL_PATH = '.cairn/hooks.json'

export interface HookServiceOptions {
  /** 全局 hooks.json 的路径（应用数据根目录）。 */
  readonly globalFile: string
  readonly storage: Pick<Storage, 'sessions' | 'projects'> &
    Partial<Pick<Storage, 'projectHookTrust'>>
  readonly workspaceTrust: WorkspaceTrustCommands
  readonly safeMode?: (() => boolean) | undefined
  readonly secrets?: (() => readonly string[]) | undefined
  readonly runTestImpl?: ((input: RunHookTestInput) => Promise<HooksTestResult>) | undefined
}

export interface HookService {
  /** 全局 + 当前会话项目（受信任时）的配置，按此顺序执行。 */
  forSession(sessionId: string): HookConfig[]
  /** 设置页只读展示：配置来源与解析结果。 */
  sourcesForSession(sessionId: string): HookSource[]
  /** 查询全局与项目 Hooks 状态、SHA-256 与信任状态。 */
  status(input: {
    readonly projectId?: string | undefined
    readonly sessionId?: string | undefined
  }): HooksStatusResult
  /** 信任指定项目的当前 Hooks 配置哈希。 */
  trust(input: {
    readonly projectId: string
    readonly sha256: string
    readonly configRelPath?: string | undefined
  }): { readonly ok: true; readonly trustStatus: HookTrustStatus }
  /** 撤销指定项目的 Hooks 配置信任。 */
  revoke(input: { readonly projectId: string; readonly configRelPath?: string | undefined }): {
    readonly ok: true
    readonly trustStatus: HookTrustStatus
  }
  /** 试运行单条 Hook 命令（受环境变量脱敏与超时保护）。 */
  test(input: {
    readonly projectId: string
    readonly sessionId?: string | undefined
    readonly event: HookEvent
    readonly command: string
    readonly timeoutMs?: number | undefined
    readonly toolName?: string | undefined
    readonly filePath?: string | undefined
  }): Promise<HooksTestResult>
}

interface RawHooksFile {
  readonly exists: boolean
  readonly sha256?: string
  readonly hooks: HookConfig[]
  readonly parseError?: string
}

function readRawHooksFile(file: string): RawHooksFile {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(file)
  } catch {
    return { exists: false, hooks: [] }
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_HOOKS_FILE_BYTES) {
    return { exists: false, hooks: [] }
  }
  let raw: Buffer
  try {
    raw = readFileSync(file)
  } catch {
    return { exists: false, hooks: [] }
  }
  const sha256 = createHash('sha256').update(raw).digest('hex')
  const text = raw.toString('utf8')
  try {
    JSON.parse(text)
  } catch {
    return { exists: true, sha256, hooks: [], parseError: 'Invalid JSON syntax.' }
  }
  return { exists: true, sha256, hooks: parseHookConfigs(text) }
}

/** 读取并解析一个 hooks.json；不存在、符号链接、超限或非法内容都按空配置处理。 */
export function readHooksFile(file: string): HookConfig[] {
  return readRawHooksFile(file).hooks
}

function annotateScope(hooks: readonly HookConfig[], scope: 'global' | 'project'): HookConfig[] {
  return hooks.map((item) => (item.scope === undefined ? { ...item, scope } : item))
}

export function createHookService(options: HookServiceOptions): HookService {
  const isSafeMode = (): boolean => options.safeMode?.() === true
  const globalRaw = (): RawHooksFile => readRawHooksFile(options.globalFile)
  const globalConfigs = (): HookConfig[] => globalRaw().hooks

  const resolveWorkspace = (input: {
    readonly projectId?: string | undefined
    readonly sessionId?: string | undefined
  }): { readonly projectId: string; readonly workspacePath: string } | undefined => {
    if (input.sessionId !== undefined) {
      const session = options.storage.sessions.get(input.sessionId)
      if (session) return { projectId: session.projectId, workspacePath: session.workspacePath }
    }
    if (input.projectId !== undefined) {
      const project = options.storage.projects?.get(input.projectId)
      if (project) return { projectId: project.projectId, workspacePath: project.path }
    }
    return undefined
  }

  const computeProjectTrust = (
    projectId: string,
    sessionId: string | undefined,
    raw: RawHooksFile,
  ): {
    readonly trustStatus: HookTrustStatus
    readonly trustedSha256?: string
    readonly allowed: boolean
  } => {
    if (!raw.exists || raw.sha256 === undefined) {
      return { trustStatus: 'none', allowed: false }
    }
    const trustStore = options.storage.projectHookTrust
    if (trustStore === undefined) {
      const ok =
        !isSafeMode() &&
        options.workspaceTrust.isTrusted({
          projectId,
          ...(sessionId === undefined ? {} : { sessionId }),
        })
      return { trustStatus: ok ? 'trusted' : 'untrusted', allowed: ok }
    }
    const record = trustStore.get(projectId, DEFAULT_PROJECT_HOOKS_REL_PATH)
    if (record === undefined || record.status !== 'trusted') {
      return { trustStatus: 'untrusted', allowed: false }
    }
    if (record.sha256 !== raw.sha256) {
      return { trustStatus: 'changed', trustedSha256: record.sha256, allowed: false }
    }
    return {
      trustStatus: 'trusted',
      trustedSha256: record.sha256,
      allowed: !isSafeMode(),
    }
  }

  const projectForSession = (
    sessionId: string,
  ): { readonly file: string; readonly hooks: HookConfig[] } | undefined => {
    const session = options.storage.sessions.get(sessionId)
    if (!session) return undefined
    const file = join(session.workspacePath, '.cairn', 'hooks.json')
    const raw = readRawHooksFile(file)
    const trust = computeProjectTrust(session.projectId, sessionId, raw)
    if (!trust.allowed) return undefined
    return { file, hooks: raw.hooks }
  }

  return {
    forSession(sessionId) {
      if (isSafeMode()) return []
      const proj = projectForSession(sessionId)
      return [...globalConfigs(), ...(proj === undefined ? [] : proj.hooks)]
    },

    sourcesForSession(sessionId) {
      const proj = projectForSession(sessionId)
      const sources: HookSource[] = [
        { source: 'global', path: options.globalFile, hooks: globalConfigs() },
      ]
      if (proj !== undefined) {
        sources.push({ source: 'project', path: proj.file, hooks: proj.hooks })
      }
      return sources
    },

    status(input) {
      const safeMode = isSafeMode()
      const gRaw = globalRaw()
      const globalSource: HookSource = {
        source: 'global',
        path: options.globalFile,
        hooks: annotateScope(gRaw.hooks, 'global'),
        ...(gRaw.sha256 === undefined ? {} : { sha256: gRaw.sha256 }),
        ...(gRaw.parseError === undefined ? {} : { parseError: gRaw.parseError }),
      }
      const target = resolveWorkspace(input)
      if (target === undefined) {
        return { safeMode, global: globalSource }
      }
      const file = join(target.workspacePath, '.cairn', 'hooks.json')
      const pRaw = readRawHooksFile(file)
      const trust = computeProjectTrust(target.projectId, input.sessionId, pRaw)
      return {
        safeMode,
        global: globalSource,
        project: {
          path: file,
          relPath: DEFAULT_PROJECT_HOOKS_REL_PATH,
          ...(pRaw.sha256 === undefined ? {} : { sha256: pRaw.sha256 }),
          ...(trust.trustedSha256 === undefined ? {} : { trustedSha256: trust.trustedSha256 }),
          trustStatus: trust.trustStatus,
          hooks: annotateScope(pRaw.hooks, 'project'),
          ...(pRaw.parseError === undefined ? {} : { parseError: pRaw.parseError }),
        },
      }
    },

    trust(input) {
      const trustStore = options.storage.projectHookTrust
      if (trustStore === undefined) {
        throw new RpcError('hooks.unavailable')
      }
      trustStore.set({
        projectId: input.projectId,
        configRelPath: input.configRelPath ?? DEFAULT_PROJECT_HOOKS_REL_PATH,
        sha256: input.sha256,
        status: 'trusted',
      })
      return { ok: true, trustStatus: 'trusted' }
    },

    revoke(input) {
      const trustStore = options.storage.projectHookTrust
      if (trustStore === undefined) {
        throw new RpcError('hooks.unavailable')
      }
      trustStore.revoke(input.projectId, input.configRelPath ?? DEFAULT_PROJECT_HOOKS_REL_PATH)
      return { ok: true, trustStatus: 'untrusted' }
    },

    async test(input) {
      if (isSafeMode()) {
        throw new RpcError('hooks.safe_mode_disabled')
      }
      const target = resolveWorkspace(input)
      if (target === undefined) {
        throw new RpcError('project.not_found', { projectId: input.projectId })
      }
      const run = options.runTestImpl ?? runHookTestCommand
      return run({
        workspacePath: target.workspacePath,
        event: input.event,
        command: input.command,
        timeoutMs: input.timeoutMs,
        toolName: input.toolName,
        filePath: input.filePath,
        secrets: options.secrets?.(),
      })
    },
  }
}
