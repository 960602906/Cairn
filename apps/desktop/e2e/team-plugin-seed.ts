/**
 * 在无网络的 e2e 里预装官方团队模板插件（不写 `.state.json` 卸载记录）。
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import {
  BUILTIN_TEAM_EXPLORE_BUILD_ID,
  BUILTIN_TEAM_PIPELINE_ID,
  BUILTIN_TEAM_REVIEW_LOOP_ID,
  BUILTIN_TEAMS,
  TEAM_EXPLORE_BUILD_ID,
  TEAM_PIPELINE_ID,
  TEAM_REVIEW_LOOP_ID,
  TEAM_REVIEW_LOOP_PLUGIN_TEXT,
  OFFICIAL_AGENT_PLUGIN_BUNDLED_AGENTS,
} from '@cairn/core'

const teamPluginId = (builtinId: string): string => {
  if (builtinId === BUILTIN_TEAM_REVIEW_LOOP_ID) return TEAM_REVIEW_LOOP_ID
  if (builtinId === BUILTIN_TEAM_EXPLORE_BUILD_ID) return TEAM_EXPLORE_BUILD_ID
  if (builtinId === BUILTIN_TEAM_PIPELINE_ID) return TEAM_PIPELINE_ID
  return builtinId
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

const texts = new Map<string, string>([
  ['team-review-loop', TEAM_REVIEW_LOOP_PLUGIN_TEXT],
  ...BUILTIN_TEAMS.filter((team) => team.id !== BUILTIN_TEAM_REVIEW_LOOP_ID).map((team) => {
    const id = teamPluginId(team.id)
    const {
      id: _id,
      version: _v,
      createdAt: _c,
      updatedAt: _u,
      schemaVersion: _s,
      ...fields
    } = team
    return [
      id,
      `${JSON.stringify(
        {
          schemaVersion: 1,
          type: 'team',
          id,
          name: id,
          author: 'Cairn',
          source: 'official',
          version: '1.0.0',
          team: {
            name: fields.name,
            description: fields.description,
            coordinator: fields.coordinator,
            members: fields.members,
            pattern: fields.pattern,
            ...(fields.reviewLoop ? { reviewLoop: fields.reviewLoop } : {}),
            ...(fields.pipeline ? { pipeline: fields.pipeline } : {}),
          },
          agents: OFFICIAL_AGENT_PLUGIN_BUNDLED_AGENTS,
        },
        null,
        2,
      )}\n`,
    ] as const
  }),
])

/** 把三个官方团队模板写入 `team-plugins/` 并记录来源。 */
export function seedOfficialTeamPlugins(userData: string): void {
  const dir = path.join(userData, 'team-plugins')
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
