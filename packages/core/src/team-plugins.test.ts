import { describe, expect, it } from 'vitest'
import {
  BUILTIN_CODER,
  BUILTIN_EXPLORER,
  BUILTIN_REVIEWER,
  BUILTIN_TESTER,
} from './agents.js'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from './team-plugins.fixture.js'
import {
  parseTeamPlugin,
  teamPluginAgentTeam,
  teamPluginInfo,
  validateTeamPluginForInstall,
} from './team-plugins.js'
import type { TeamValidationContext } from './teams.js'

const validationContext: TeamValidationContext = {
  agent: (agentId) =>
    [BUILTIN_CODER, BUILTIN_EXPLORER, BUILTIN_REVIEWER, BUILTIN_TESTER].find(
      (agent) => agent.id === agentId,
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
    expect(team.members).toEqual([BUILTIN_EXPLORER.id, BUILTIN_REVIEWER.id])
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