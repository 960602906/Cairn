/**
 * 用户生命周期 Hooks 配置服务（ADR-0069，M13-04）。
 *
 * 全局配置位于应用数据根目录的 `hooks.json`，始终加载；项目配置位于当前会话工作区的
 * `.cairn/hooks.json`，仅当项目有效信任（已信任且未处于安全模式）时加载。Worktree 会话继承
 * 主项目信任，但读取当前工作区的配置。
 *
 * 服务只负责读取与校验配置；实际执行由宿主进程在沙箱内完成，主进程把解析后的配置随
 * `host.init` 下发。
 */
import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseHookConfigs, type HookConfig, type HookSource } from '@cairn/core'
import type { Storage } from '@cairn/storage'
import type { WorkspaceTrustCommands } from './workspace-trust-service.js'

/** 单个 hooks.json 的体积上限，防止读取异常大的文件。 */
export const MAX_HOOKS_FILE_BYTES = 256 * 1024

export interface HookServiceOptions {
  /** 全局 hooks.json 的路径（应用数据根目录）。 */
  readonly globalFile: string
  readonly storage: Pick<Storage, 'sessions' | 'projects'>
  readonly workspaceTrust: WorkspaceTrustCommands
}

export interface HookService {
  /** 全局 + 当前会话项目（受信任时）的配置，按此顺序执行。 */
  forSession(sessionId: string): HookConfig[]
  /** 设置页只读展示：配置来源与解析结果。 */
  sourcesForSession(sessionId: string): HookSource[]
}

/** 读取并解析一个 hooks.json；不存在、符号链接、超限或非法内容都按空配置处理。 */
export function readHooksFile(file: string): HookConfig[] {
  let stat: ReturnType<typeof lstatSync>
  try {
    stat = lstatSync(file)
  } catch {
    return []
  }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_HOOKS_FILE_BYTES) return []
  try {
    return parseHookConfigs(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
}

export function createHookService(options: HookServiceOptions): HookService {
  const globalConfigs = (): HookConfig[] => readHooksFile(options.globalFile)

  const projectFile = (sessionId: string): string | undefined => {
    const session = options.storage.sessions.get(sessionId)
    if (!session) return undefined
    if (!options.workspaceTrust.isTrusted({ projectId: session.projectId, sessionId })) {
      return undefined
    }
    return join(session.workspacePath, '.cairn', 'hooks.json')
  }

  const projectConfigs = (sessionId: string): HookConfig[] => {
    const file = projectFile(sessionId)
    return file === undefined ? [] : readHooksFile(file)
  }

  return {
    forSession(sessionId) {
      return [...globalConfigs(), ...projectConfigs(sessionId)]
    },
    sourcesForSession(sessionId) {
      const file = projectFile(sessionId)
      const sources: HookSource[] = [
        { source: 'global', path: options.globalFile, hooks: globalConfigs() },
      ]
      if (file !== undefined) {
        sources.push({ source: 'project', path: file, hooks: readHooksFile(file) })
      }
      return sources
    },
  }
}
