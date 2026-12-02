import { officialAgentTemplates } from './agents.js'

const bundledAgents = officialAgentTemplates().map(({ id, fields }) => ({ id, ...fields }))

/** 与官方目录 `agents/agent-explorer.json` 一致（cairn-provider-plugins）。 */
export const AGENT_EXPLORER_PLUGIN_TEXT = `${JSON.stringify(
  {
    schemaVersion: 1,
    type: 'agent',
    id: 'agent-explorer',
    name: '代码探索员',
    author: 'Cairn',
    source: 'official',
    version: '1.0.0',
    description: 'Read-only code exploration for locating files, dependencies, and call chains.',
    homepage: 'https://github.com/960602906/Cairn',
    agent: officialAgentTemplates().find((item) => item.id === 'agent-explorer')!.fields,
  },
  null,
  2,
)}\n`

export { bundledAgents as OFFICIAL_AGENT_PLUGIN_BUNDLED_AGENTS }