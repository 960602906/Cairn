/**
 * 项目信任模型（ADR-0068，M13-03）：解析项目有效信任状态并报告项目级可执行配置的状态。
 *
 * - 只有 `trustState === 'trusted'` 且未处于安全模式时，项目 Hooks 与项目 Agent 才可加载。
 * - Worktree 会话继承所属主项目的信任状态，但扫描当前会话工作区（Worktree 路径）下的 `.cairn/`。
 * - `unknown` / `untrusted` 都按未信任处理；安全模式强制视为未信任。
 */
import { readdirSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { RpcError, type ProjectConfigStatus, type ProjectTrustState } from '@cairn/protocol'
import type { Storage } from '@cairn/storage'

export interface WorkspaceTrustOptions {
  readonly storage: Pick<Storage, 'projects' | 'sessions'>
  readonly safeMode: () => boolean
}

export interface WorkspaceTrustCommands {
  configStatus(input: { projectId: string; sessionId?: string | undefined }): ProjectConfigStatus
  /** 项目 Hooks / 项目 Agent 是否允许加载；项目不存在时按未信任处理。 */
  isTrusted(input: { projectId: string; sessionId?: string | undefined }): boolean
}

/** 有效信任：项目显式信任且未处于安全模式。 */
export function effectiveProjectTrust(trustState: ProjectTrustState, safeMode: boolean): boolean {
  return trustState === 'trusted' && !safeMode
}

function scanCairnFiles(
  workspacePath: string,
  directory: string,
  accept: (name: string) => boolean,
): string[] {
  const root = join(workspacePath, '.cairn', directory)
  let entries: Dirent[]
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return []
  }
  return entries
    .filter((entry) => !entry.isSymbolicLink() && entry.isFile() && accept(entry.name))
    .map((entry) =>
      directory === '' ? `.cairn/${entry.name}` : `.cairn/${directory}/${entry.name}`,
    )
    .sort()
}

/** 未注入信任服务时的安全默认值：一律按未信任处理。 */
export const untrustedWorkspaceTrust: WorkspaceTrustCommands = {
  configStatus: (input) => ({
    projectId: input.projectId,
    trustState: 'unknown',
    effectiveTrusted: false,
    safeMode: true,
    blockedByTrust: true,
    hooks: [],
    agents: [],
  }),
  isTrusted: () => false,
}

export function createWorkspaceTrustService(
  options: WorkspaceTrustOptions,
): WorkspaceTrustCommands {
  const { storage } = options

  const resolve = (
    input: { projectId: string; sessionId?: string | undefined },
    strict: boolean,
  ): { workspacePath: string; status: ProjectConfigStatus } | undefined => {
    const project = storage.projects.get(input.projectId)
    if (!project || project.removedAt !== undefined) {
      if (strict) throw new RpcError('project.not_found', { projectId: input.projectId })
      return undefined
    }
    const session =
      input.sessionId === undefined ? undefined : storage.sessions.get(input.sessionId)
    const workspacePath =
      session !== undefined && session.projectId === project.projectId
        ? session.workspacePath
        : project.path
    const safeMode = options.safeMode()
    const effectiveTrusted = effectiveProjectTrust(project.trustState, safeMode)
    const blockedByTrust = !effectiveTrusted
    const entries = (paths: readonly string[]) => paths.map((path) => ({ path, blockedByTrust }))
    return {
      workspacePath,
      status: {
        projectId: project.projectId,
        trustState: project.trustState,
        effectiveTrusted,
        safeMode,
        blockedByTrust,
        hooks: entries(scanCairnFiles(workspacePath, '', (name) => name.startsWith('hooks.'))),
        agents: entries(scanCairnFiles(workspacePath, 'agents', (name) => name.endsWith('.md'))),
      },
    }
  }

  return {
    configStatus(input) {
      return resolve(input, true)!.status
    },
    isTrusted(input) {
      return resolve(input, false)?.status.effectiveTrusted ?? false
    },
  }
}
