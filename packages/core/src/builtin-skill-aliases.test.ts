import { describe, expect, it } from 'vitest'
import { BUILTIN_SKILL_ALIASES, resolveSkillAlias } from './builtin-skill-aliases.js'

describe('resolveSkillAlias', () => {
  it('maps legacy built-in names to the current directory name', () => {
    expect(BUILTIN_SKILL_ALIASES['add-mcp']).toBe('mcp-management')
    expect(BUILTIN_SKILL_ALIASES['grill-me']).toBe('plan-interview')
    expect(resolveSkillAlias('add-mcp')).toBe('mcp-management')
    expect(resolveSkillAlias('grill-me')).toBe('plan-interview')
  })

  it('trims whitespace and leaves unknown names unchanged', () => {
    expect(resolveSkillAlias('  mcp-management  ')).toBe('mcp-management')
    expect(resolveSkillAlias('custom-skill')).toBe('custom-skill')
  })
})
