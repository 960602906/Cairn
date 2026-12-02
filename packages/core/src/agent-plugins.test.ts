import { describe, expect, it } from 'vitest'
import { BUILTIN_TOOL_CATALOG } from './agents.js'
import { AGENT_EXPLORER_PLUGIN_TEXT } from './agent-plugins.fixture.js'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from './team-plugins.fixture.js'
import { parseTeamPlugin } from './team-plugins.js'
import {
  agentPluginDefinition,
  agentPluginInfo,
  parseAgentPlugin,
  validateAgentPluginForInstall,
} from './agent-plugins.js'

const validationContext = {
  knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
  mcpServers: [],
  mcpTools: [],
  skillNames: [],
  hasModel: () => true,
}

describe('agent template plugins (ADR-0056)', () => {
  it('parses official agent-explorer sample and uses agent.name for displayName', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    expect(manifest.id).toBe('agent-explorer')
    const info = agentPluginInfo(manifest, 'official')
    expect(info.displayName).toEqual(manifest.agent.name)
    expect(info.name).toBe('代码探索员')
  })

  it('expands to a published AgentDefinition', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    validateAgentPluginForInstall(manifest, validationContext)
    const definition = agentPluginDefinition(manifest, 'official')
    expect(definition.id).toBe('agent-explorer')
    expect(definition.source).toBe('official')
    expect(definition.permissions).toBe('read-only')
  })

  it('accepts official catalog $schema on agent and team plugins', () => {
    const agent = parseAgentPlugin(
      AGENT_EXPLORER_PLUGIN_TEXT.replace(
        '"schemaVersion": 1',
        '"$schema": "../schema/agent-plugin.schema.json",\n    "schemaVersion": 1',
      ),
    )
    expect(agent.id).toBe('agent-explorer')
    const team = parseTeamPlugin(
      TEAM_REVIEW_LOOP_PLUGIN_TEXT.replace(
        '"schemaVersion": 1',
        '"$schema": "../schema/team-plugin.schema.json",\n    "schemaVersion": 1',
      ),
    )
    expect(team.id).toBe('team-review-loop')
    expect(team.agents?.length).toBeGreaterThan(0)
  })

  it('rejects non-agent plugin types from file install', () => {
    expect(() =>
      parseAgentPlugin(
        JSON.stringify({
          schemaVersion: 1,
          type: 'provider',
          id: 'acme',
          name: 'Acme',
          agent: {
            name: { 'en-US': 'X' },
            description: { 'en-US': 'Y' },
            instructions: '',
            model: { mode: 'inherit' },
            tools: { allow: ['read_file'] },
            skills: { allow: [] },
            permissions: 'read-only',
            limits: {},
            context: { includeProjectInstructions: true, compaction: 'auto' },
            memory: { scopes: ['session'], write: 'never' },
          },
        }),
      ),
    ).toThrow(/this Cairn only installs agent plugins/i)
  })
})
