/**
 * 合成大库夹具（M11-01）：用正式存储接口把 `@cairn/core/testing` 生成的事件写进 SQLite。
 *
 * 同时供 Playwright（在应用启动前预置 `CAIRN_USER_DATA_DIR/data/cairn.db`）与 vitest 的
 * 主进程性能测试使用。事件内容与 `pnpm eval` 无关，只用于度量打开、归约、列表与启动耗时。
 */
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import {
  buildSynthDataset,
  seedSessionViewSnapshots,
  writeSynthDataset,
  type SynthOptions,
  type SynthPreset,
} from '@cairn/core/testing'
import { openSqliteStorage } from '@cairn/storage'

export type { SynthOptions, SynthPreset }

export interface SynthDatabaseOptions extends SynthOptions {
  /** 项目目录前缀；默认与数据库同级的 `projects/`。 */
  readonly projectRoot?: string
  /** 是否创建项目目录（e2e 打开会话时需要工作区存在）。 */
  readonly createWorkspaceDirs?: boolean
  /**
   * 写库后为每个会话生成投影快照。默认：`long-session` / `virtual-scroll` 为 true，
   * 其余预设为 false（`large` 写 500 份全量快照过慢）。
   */
  readonly seedSnapshots?: boolean
}

export interface SynthSessionInfo {
  readonly sessionId: string
  readonly projectId: string
  readonly projectPath: string
  readonly title: string
  readonly turns: number
  readonly events: number
}

export interface SynthDatabase {
  readonly file: string
  readonly sessions: readonly SynthSessionInfo[]
  readonly eventCount: number
}

/** 生成（或追加到）指定数据库文件。文件所在目录不存在时自动创建。 */
export function generateSynthDatabase(
  file: string,
  preset: SynthPreset = 'large',
  options: SynthDatabaseOptions = {},
): SynthDatabase {
  mkdirSync(path.dirname(file), { recursive: true })
  const projectRoot = options.projectRoot ?? path.join(path.dirname(file), 'projects')
  const dataset = buildSynthDataset(preset, { ...options, projectRoot })
  if (options.createWorkspaceDirs) {
    for (const session of dataset.sessions) mkdirSync(session.projectPath, { recursive: true })
  }
  const seedSnapshots =
    options.seedSnapshots ?? (preset === 'long-session' || preset === 'virtual-scroll')
  const storage = openSqliteStorage({ file })
  try {
    writeSynthDataset(storage, dataset)
    if (seedSnapshots) seedSessionViewSnapshots(storage.sessionViewSnapshots, dataset)
  } finally {
    storage.close()
  }
  return {
    file,
    eventCount: dataset.eventCount,
    sessions: dataset.sessions.map((session) => ({
      sessionId: session.sessionId,
      projectId: session.projectId,
      projectPath: session.projectPath,
      title: session.title,
      turns: session.turns,
      events: session.events.length,
    })),
  }
}
