import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { resolveSkillAlias } from '@cairn/core'
import { parseSkillMarkdown } from '@cairn/skills'
import { describe, expect, it } from 'vitest'
import { BUILTIN_SKILLS, BUILTIN_SMOKE_SKILL } from '../../scripts/builtin-skill.mjs'
import { resolveBuiltinSkillsDir } from './builtin-skills.js'

describe('resolveBuiltinSkillsDir', () => {
  it('uses the development resources directory outside an installed app', () => {
    expect(
      resolveBuiltinSkillsDir({
        packaged: false,
        moduleDir: path.join('app', 'out', 'main'),
        resourcesPath: path.join('app', 'resources'),
      }),
    ).toBe(path.join('app', 'out', 'main', '../../resources/skills'))
  })

  it('uses extraResources next to app.asar in an installed app', () => {
    expect(
      resolveBuiltinSkillsDir({
        packaged: true,
        moduleDir: path.join('app', 'resources', 'app.asar', 'out', 'main'),
        resourcesPath: path.join('app', 'resources'),
      }),
    ).toBe(path.join('app', 'resources', 'skills'))
  })
})

describe('built-in skills resources', () => {
  const skillsDir = resolveBuiltinSkillsDir({
    packaged: false,
    moduleDir: import.meta.dirname,
    resourcesPath: '',
  })

  it('ships the built-in skill set and each SKILL.md parses', () => {
    expect(readdirSync(skillsDir).sort()).toEqual(BUILTIN_SKILLS)
    for (const name of BUILTIN_SKILLS) {
      const markdown = readFileSync(path.join(skillsDir, name, 'SKILL.md'))
      const skill = parseSkillMarkdown(markdown)
      expect(skill.name).toBe(name)
    }
    const grill = parseSkillMarkdown(
      readFileSync(path.join(skillsDir, BUILTIN_SMOKE_SKILL, 'SKILL.md')),
    )
    expect(grill.description).toContain('Interview the user')
    expect(grill.body).toContain('# Plan interview')
    const authoring = parseSkillMarkdown(
      readFileSync(path.join(skillsDir, 'skill-authoring', 'SKILL.md')),
    )
    expect(authoring.description).toContain('creating a Cairn skill')
    expect(authoring.body).toContain('# Skill authoring')
    const mcp = parseSkillMarkdown(readFileSync(path.join(skillsDir, 'mcp-management', 'SKILL.md')))
    expect(mcp.description).toContain('MCP servers')
    expect(mcp.body).toContain('# MCP management')
    const agents = parseSkillMarkdown(
      readFileSync(path.join(skillsDir, 'agent-management', 'SKILL.md')),
    )
    expect(agents.description).toContain('Create, inspect, edit, or delete')
    expect(agents.body).toContain('# Agent management')
  })

  it('keeps legacy slash names mapped to the renamed built-ins', () => {
    expect(resolveSkillAlias('add-mcp')).toBe('mcp-management')
    expect(resolveSkillAlias('grill-me')).toBe(BUILTIN_SMOKE_SKILL)
  })
})
