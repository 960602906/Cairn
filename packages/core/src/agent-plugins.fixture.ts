import { officialAgentTemplates } from './agents.js'

const bundledAgents = officialAgentTemplates().map(({ id, fields }) => ({ id, ...fields }))

const agentPluginText = (
  id: string,
  name: string,
  description: string,
): string =>
  `${JSON.stringify(
    {
      schemaVersion: 1,
      type: 'agent',
      id,
      name,
      author: 'Cairn',
      source: 'official',
      version: '1.0.0',
      description,
      homepage: 'https://github.com/960602906/Cairn',
      agent: officialAgentTemplates().find((item) => item.id === id)!.fields,
    },
    null,
    2,
  )}\n`

/** 与官方目录 `agents/agent-explorer.json` 一致（cairn-provider-plugins）。 */
export const AGENT_EXPLORER_PLUGIN_TEXT = agentPluginText(
  'agent-explorer',
  '代码探索员',
  'Read-only code exploration for locating files, dependencies, and call chains.',
)

export const AGENT_REVIEWER_PLUGIN_TEXT = agentPluginText(
  'agent-reviewer',
  '代码审查员',
  'Structured code review with severity-ranked findings.',
)

export const AGENT_TESTER_PLUGIN_TEXT = agentPluginText(
  'agent-tester',
  '测试补全员',
  'Writes and runs tests within scoped file and shell permissions.',
)

export { bundledAgents as OFFICIAL_AGENT_PLUGIN_BUNDLED_AGENTS }