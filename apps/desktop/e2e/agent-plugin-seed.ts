/**
 * 在无网络的 e2e 里预装官方 Agent 模板插件（不写 `.state.json` 卸载记录）。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  AGENT_EXPLORER_PLUGIN_TEXT,
  AGENT_REVIEWER_PLUGIN_TEXT,
  AGENT_TESTER_PLUGIN_TEXT,
} from '@cairn/core'

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const texts = new Map<string, string>([
  ['agent-explorer', AGENT_EXPLORER_PLUGIN_TEXT],
  ['agent-reviewer', AGENT_REVIEWER_PLUGIN_TEXT],
  ['agent-tester', AGENT_TESTER_PLUGIN_TEXT],
])

/** 把三个官方 Agent 模板写入 `agent-plugins/` 并记录来源。 */
export function seedOfficialAgentPlugins(userData: string): void {
  const dir = path.join(userData, 'agent-plugins')
  mkdirSync(dir, { recursive: true })
  const plugins: Record<string, { origin: 'official'; sha256: string }> = {}
  for (const [id, text] of texts) {
    writeFileSync(path.join(dir, `${id}.json`), text)
    plugins[id] = { origin: 'official', sha256: sha256(text) }
  }
  writeFileSync(
    path.join(dir, '.provenance.json'),
    `${JSON.stringify({ version: 1, plugins }, null, 2)}\n`,
  )
}
