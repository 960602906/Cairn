import { describe, expect, it } from 'vitest'
import { BUILTIN_TOOL_CATALOG } from './agents.js'
import { AGENT_EXPLORER_PLUGIN_TEXT } from './agent-plugins.fixture.js'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from './team-plugins.fixture.js'
import { parseTeamPlugin } from './team-plugins.js'
import {
  AGENT_PLUGIN_MAX_BYTES,
  AgentPluginError,
  agentPluginDefinition,
  agentPluginInfo,
  agentPluginPublishedVersion,
  agentSourceFromOrigin,
  agentCatalogDisplayIcon,
  agentPluginDisplayIcon,
  parseAgentPlugin,
  resolveAgentPluginIcons,
  validateAgentPluginForInstall,
} from './agent-plugins.js'

const validationContext = {
  knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
  mcpServers: [],
  mcpTools: [],
  skillNames: [],
  hasModel: () => true,
}

describe('agent template plugins (ADR-0057)', () => {
  it('parses official agent-explorer sample and uses agent.name for displayName', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    expect(manifest.id).toBe('agent-explorer')
    const info = agentPluginInfo(manifest, 'official')
    expect(info.displayName).toEqual(manifest.agent.name)
    expect(info.name).toBe('代码探索员')
  })

  it('maps optional manifest metadata onto plugin info', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    expect(
      agentPluginInfo(
        { ...manifest, author: 'ACME', homepage: 'https://example.com', version: '3.0.0' },
        'official',
      ),
    ).toMatchObject({
      author: 'ACME',
      homepage: 'https://example.com',
      version: '3.0.0',
    })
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

  it('formats parse errors with and without field paths', () => {
    try {
      parseAgentPlugin(JSON.stringify({ schemaVersion: 1, type: 'agent' }))
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(AgentPluginError)
      expect((error as AgentPluginError).path).toBeTruthy()
    }
    try {
      parseAgentPlugin('not json')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(AgentPluginError)
      expect((error as AgentPluginError).path).toBeUndefined()
    }
  })

  it('rejects invalid JSON, oversize text, and bad schema versions', () => {
    expect(() => parseAgentPlugin('{')).toThrow(/not valid JSON/i)
    expect(() => parseAgentPlugin('x'.repeat(AGENT_PLUGIN_MAX_BYTES + 1))).toThrow(/too large/i)
    expect(() =>
      parseAgentPlugin(JSON.stringify({ schemaVersion: 9, type: 'agent', id: 'x', agent: {} })),
    ).toThrow(/Unsupported plugin schemaVersion/)
    expect(() =>
      parseAgentPlugin(
        JSON.stringify({ schemaVersion: 1, type: 'agent', id: 'bad id', agent: {} }),
      ),
    ).toThrow(/Invalid plugin/)
    expect(() =>
      parseAgentPlugin(JSON.stringify({ schemaVersion: 1, type: 'agent', id: 'x' })),
    ).toThrow(/Invalid plugin/)
    expect(agentSourceFromOrigin('local')).toBe('local')
    expect(agentSourceFromOrigin('official')).toBe('official')
    expect(agentSourceFromOrigin('third-party')).toBe('third-party')
    expect(() => parseAgentPlugin(JSON.stringify({ schemaVersion: 1, type: 'agent' }))).toThrow(
      /Invalid plugin/,
    )
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    const sparse = agentPluginInfo(
      {
        ...manifest,
        author: undefined,
        version: undefined,
        description: undefined,
        homepage: undefined,
        icon: undefined,
      },
      'local',
    )
    expect(sparse.author).toBeUndefined()
    expect(sparse.version).toBeUndefined()
    expect(sparse.description).toBeUndefined()
    expect(sparse.homepage).toBeUndefined()
  })

  it('maps published version strings and resolves relative icons', () => {
    expect(agentPluginPublishedVersion(undefined)).toBe(1)
    expect(agentPluginPublishedVersion('')).toBe(1)
    expect(agentPluginPublishedVersion('2.3.4')).toBe(2)
    expect(agentPluginPublishedVersion('0.9')).toBe(1)
    expect(agentPluginPublishedVersion('x')).toBe(1)
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    expect(resolveAgentPluginIcons(manifest, 'https://example.com')).toEqual(manifest)
    const withIcon = resolveAgentPluginIcons(
      { ...manifest, icon: 'icons/explorer.png' },
      'https://example.com/agents/agent-explorer.json',
    )
    expect(withIcon.icon).toBe('https://example.com/agents/icons/explorer.png')
    const rich = agentPluginInfo(
      {
        ...manifest,
        author: 'Cairn',
        version: '3.0.0',
        description: 'desc',
        homepage: 'https://example.com',
        icon: 'https://example.com/icon.png',
      },
      'third-party',
    )
    expect(rich).toMatchObject({
      author: 'Cairn',
      version: '3.0.0',
      description: 'desc',
      homepage: 'https://example.com',
      origin: 'third-party',
    })
    expect(rich.icon).toBeDefined()
  })

  it('fails install validation when agent fields are invalid', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    expect(() =>
      validateAgentPluginForInstall(
        { ...manifest, agent: { ...manifest.agent, name: {} } },
        validationContext,
      ),
    ).toThrow(/Invalid agent template/)
  })

  it('builds agent definitions from plugin manifests', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    const definition = agentPluginDefinition(manifest, 'third-party')
    expect(definition.source).toBe('third-party')
    expect(definition.id).toBe('agent-explorer')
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

describe('agent plugin display icons', () => {
  it('prefers envelope image over agent.icon token', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    expect(agentPluginDisplayIcon({ ...manifest, icon: 'https://cdn.example/icon.png' })).toBe(
      'https://cdn.example/icon.png',
    )
    expect(
      agentCatalogDisplayIcon({
        id: 'agent-planner',
        envelopeIcon: 'https://cdn.example/planner.png',
        agentIcon: 'list-checks',
      }),
    ).toBe('https://cdn.example/planner.png')
  })

  it('falls back to agent.icon and bundled official tokens', () => {
    const manifest = parseAgentPlugin(AGENT_EXPLORER_PLUGIN_TEXT)
    const catalogEnvelope =
      'https://raw.githubusercontent.com/960602906/cairn-provider-plugins/main/icons/agent-explorer.svg'
    expect(agentPluginDisplayIcon({ ...manifest, icon: catalogEnvelope })).toBe(catalogEnvelope)
    expect(agentPluginDisplayIcon(manifest)).toBe('sparkles')
    expect(agentPluginInfo(manifest, 'official').icon).toBe('sparkles')
    expect(agentCatalogDisplayIcon({ id: 'agent-writer', agentIcon: 'file-text' })).toBe(
      'file-text',
    )
    expect(agentCatalogDisplayIcon({ id: 'agent-reviewer' })).toBe('shield')
  })
})
