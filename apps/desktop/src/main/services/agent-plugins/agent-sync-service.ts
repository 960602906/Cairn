/**
 * 官方 Agent 插件自动同步（ADR-0056）：目录可达时安装尚未卸载的官方 Agent 模板。
 */
import fs from 'node:fs'
import path from 'node:path'
import { RpcError } from '@cairn/protocol'
import type { AgentCatalogService } from './agent-catalog-service.js'
import type { AgentPluginService } from './agent-plugin-service.js'

export const AGENT_PLUGIN_STATE_FILE = '.state.json'

interface AgentPluginState {
  readonly uninstalledOfficial: readonly string[]
}

const readState = (dir: string): AgentPluginState => {
  const file = path.join(dir, AGENT_PLUGIN_STATE_FILE)
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { uninstalledOfficial?: unknown }
    const list = raw.uninstalledOfficial
    return {
      uninstalledOfficial: Array.isArray(list)
        ? list.filter((item): item is string => typeof item === 'string')
        : [],
    }
  } catch {
    return { uninstalledOfficial: [] }
  }
}

const writeState = (dir: string, state: AgentPluginState) => {
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, AGENT_PLUGIN_STATE_FILE)
  const temp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify({ version: 1, ...state }, null, 2)}\n`)
  fs.renameSync(temp, file)
}

export interface AgentSyncServiceOptions {
  readonly dir: string
  readonly catalog: Pick<AgentCatalogService, 'list' | 'preview' | 'install'>
  readonly plugins: Pick<AgentPluginService, 'list' | 'remove'>
  readonly userAgentOccupied?: (id: string) => boolean
}

export interface AgentSyncService {
  syncOfficial(): Promise<{ installed: string[]; error?: { code: string } }>
  markUninstalled(id: string): void
  clearUninstalled(id: string): void
}

export function createAgentSyncService(options: AgentSyncServiceOptions): AgentSyncService {
  return {
    async syncOfficial() {
      const installed: string[] = []
      const forget = (id: string) => {
        const state = readState(options.dir)
        if (!state.uninstalledOfficial.includes(id)) return
        writeState(options.dir, {
          uninstalledOfficial: state.uninstalledOfficial.filter((item) => item !== id),
        })
      }
      try {
        const { plugins: catalog } = await options.catalog.list()
        const local = new Set(options.plugins.list().plugins.map((plugin) => plugin.id))
        const state = readState(options.dir)
        const skip = new Set(state.uninstalledOfficial)
        for (const entry of catalog) {
          if (entry.source !== 'official') continue
          if (local.has(entry.id) || skip.has(entry.id)) continue
          if (options.userAgentOccupied?.(entry.id)) continue
          const preview = await options.catalog.preview({ id: entry.id })
          await options.catalog.install({ id: entry.id, sha256: preview.sha256 })
          installed.push(entry.id)
          local.add(entry.id)
          forget(entry.id)
        }
      } catch (error) {
        const code = error instanceof RpcError ? error.code : undefined
        return code ? { installed, error: { code } } : { installed }
      }
      return { installed }
    },

    markUninstalled(id) {
      const state = readState(options.dir)
      if (state.uninstalledOfficial.includes(id)) return
      writeState(options.dir, { uninstalledOfficial: [...state.uninstalledOfficial, id] })
    },

    clearUninstalled(id) {
      const state = readState(options.dir)
      if (!state.uninstalledOfficial.includes(id)) return
      writeState(options.dir, {
        uninstalledOfficial: state.uninstalledOfficial.filter((item) => item !== id),
      })
    },
  }
}
