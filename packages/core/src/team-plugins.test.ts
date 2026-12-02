import { describe, expect, it } from 'vitest'
import { agentForTeamValidation, BUILTIN_CODER, officialAgentTemplates } from './agents.js'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from './team-plugins.fixture.js'
import {
  parseTeamPlugin,
  resolveTeamPluginIcons,
  TEAM_PLUGIN_MAX_BYTES,
  TeamPluginError,
  teamPluginAgentTeam,
  teamPluginInfo,
  teamPluginPublishedVersion,
  teamSourceFromOrigin,
  validateTeamPluginForInstall,
} from './team-plugins.js'
import type { TeamValidationContext } from './teams.js'

const officialAgents = officialAgentTemplates().map(({ id, fields }) => ({
  id,
  version: 1,
  source: 'official' as const,
  status: 'published' as const,
  ...fields,
  createdAt: 0,
  updatedAt: 0,
  schemaVersion: 1 as const,
}))

const officialAgentIds = officialAgents.map((agent) => agent.id)

const validationContext: TeamValidationContext = {
  agent: (agentId) =>
    agentForTeamValidation(
      agentId,
      (id) => [BUILTIN_CODER, ...officialAgents].find((agent) => agent.id === id),
      officialAgentIds,
    ),
}

describe('team template plugins (ADR-0055)', () => {
  it('parses official team-review-loop sample and uses team.name for displayName', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    expect(manifest.id).toBe('team-review-loop')
    const info = teamPluginInfo(manifest, 'official')
    expect(info.displayName).toEqual(manifest.team.name)
    expect(info.name).toBe('team-review-loop')
  })

  it('expands to a published AgentTeam and validates bundled builtin agents', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    validateTeamPluginForInstall(manifest, validationContext)
    const team = teamPluginAgentTeam(manifest)
    expect(team.name['en-US']).toBe('Code review pair')
    expect(team.pattern).toBe('review-loop')
    expect(team.members).toEqual(['agent-explorer', 'agent-reviewer'])
  })

  it('formats parse errors with and without field paths', () => {
    try {
      parseTeamPlugin(JSON.stringify({ schemaVersion: 1, type: 'team' }))
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(TeamPluginError)
      expect((error as TeamPluginError).path).toBeTruthy()
    }
    try {
      parseTeamPlugin('not json')
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(TeamPluginError)
      expect((error as TeamPluginError).path).toBeUndefined()
    }
  })

  it('rejects invalid JSON and unsupported schema versions', () => {
    expect(() => parseTeamPlugin('{')).toThrow(/not valid JSON/i)
    expect(() => parseTeamPlugin('x'.repeat(TEAM_PLUGIN_MAX_BYTES + 1))).toThrow(/too large/i)
    expect(() =>
      parseTeamPlugin(JSON.stringify({ schemaVersion: 9, type: 'team', id: 'x', team: {} })),
    ).toThrow(/Unsupported plugin schemaVersion/)
    expect(() =>
      parseTeamPlugin(JSON.stringify({ schemaVersion: 1, type: 'team', id: 'bad id', team: {} })),
    ).toThrow(/Invalid plugin/)
    expect(teamSourceFromOrigin('third-party')).toBe('third-party')
    expect(teamSourceFromOrigin('official')).toBe('official')
    expect(teamSourceFromOrigin('local')).toBe('local')
    expect(() => parseTeamPlugin(JSON.stringify({ schemaVersion: 1, type: 'team' }))).toThrow(
      /Invalid plugin/,
    )
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const sparse = teamPluginInfo(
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
  })

  it('maps published versions and bundles agent ids in plugin info', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const info = teamPluginInfo(manifest, 'official')
    expect(info.bundledAgentIds).toEqual(['agent-explorer', 'agent-reviewer', 'agent-tester'])
    expect(teamPluginPublishedVersion(undefined)).toBe(1)
    expect(teamPluginPublishedVersion('10.2')).toBe(10)
    expect(teamPluginPublishedVersion('0.2')).toBe(1)
    expect(resolveTeamPluginIcons(manifest, 'https://example.com')).toEqual(manifest)
    const withIcon = resolveTeamPluginIcons(
      { ...manifest, icon: 'icons/team.png' },
      'https://example.com/teams/x.json',
    )
    expect(withIcon.icon).toBe('https://example.com/teams/icons/team.png')
    const { agents: _agents, ...withoutBundled } = manifest
    const sparse = teamPluginInfo(
      { ...withoutBundled, agents: undefined } as typeof manifest,
      'local',
    )
    expect(sparse.bundledAgentIds).toEqual([])
    const rich = teamPluginInfo(
      {
        ...manifest,
        author: 'Cairn',
        version: '4.0.0',
        description: 'desc',
        homepage: 'https://example.com',
        icon: 'https://example.com/icon.png',
      },
      'official',
    )
    expect(rich).toMatchObject({
      author: 'Cairn',
      version: '4.0.0',
      description: 'desc',
      homepage: 'https://example.com',
    })
  })

  it('uses plugin version when building AgentTeam records', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    expect(teamPluginAgentTeam({ ...manifest, version: '4.1.0' }).version).toBe(4)
    expect(teamPluginAgentTeam({ ...manifest, version: undefined }).version).toBe(1)
  })

  it('surfaces validation issue paths on TeamPluginError', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    try {
      validateTeamPluginForInstall(
        {
          ...manifest,
          team: { ...manifest.team, members: ['missing-agent'] },
        },
        { agent: () => undefined },
      )
      throw new Error('expected throw')
    } catch (error) {
      expect(error).toBeInstanceOf(TeamPluginError)
      expect((error as TeamPluginError).path).toBeTruthy()
    }
  })

  it('rejects install when bundled agents are missing from storage', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    expect(() =>
      validateTeamPluginForInstall(manifest, {
        agent: (id) => (id === BUILTIN_CODER.id ? BUILTIN_CODER : undefined),
      }),
    ).toThrow(/Invalid team template/)
  })

  it('rejects invalid team templates before install', () => {
    const manifest = parseTeamPlugin(TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    expect(() => validateTeamPluginForInstall(manifest, { agent: () => undefined })).toThrow(
      /Invalid team template/,
    )
  })

  it('rejects non-team plugin types from file install', () => {
    expect(() =>
      parseTeamPlugin(
        JSON.stringify({
          schemaVersion: 1,
          type: 'provider',
          id: 'acme',
          name: 'Acme',
          team: {
            name: { 'en-US': 'X' },
            description: { 'en-US': 'Y' },
            coordinator: BUILTIN_CODER.id,
            members: [],
            pattern: 'delegate',
          },
        }),
      ),
    ).toThrow(/this Cairn only installs team plugins/i)
  })
})
