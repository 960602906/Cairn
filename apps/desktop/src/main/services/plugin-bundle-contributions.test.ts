import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  activeBundlesOf,
  assemblePluginScopedRules,
  loadPluginAgents,
  loadPluginHooks,
  loadPluginMcpSpecs,
  loadPluginScopedRuleEntries,
  loadPluginSkills,
  loadPluginSlashCommands,
  isPluginAgentId,
  listPluginSkillEntries,
  parsePluginAgentId,
} from './plugin-bundle-contributions.js'
import { formatAgentMarkdown } from './agent-markdown.js'
import type { ActivePluginBundle } from './plugin-bundle-contributions.js'

describe('plugin-bundle-contributions (M16-01)', () => {
  const dirs: string[] = []
  const makeDir = () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-plugin-contrib-'))
    dirs.push(dir)
    return dir
  }
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const bundle = (root: string, executableAllowed: boolean): ActivePluginBundle => ({
    pluginId: 'acme.kit',
    installPath: root,
    executableAllowed,
    capabilities: {
      skills: [],
      rules: [],
      commands: [],
      agents: [],
      hookCommands: [],
      mcpServers: [],
      hasExecutable: true,
    },
    manifest: {
      schemaVersion: 1,
      id: 'acme.kit',
      version: '1.0.0',
      name: 'Kit',
      description: 'Test kit',
      contributes: {
        skills: './skills',
        rules: './rules',
        commands: './commands',
        agents: './agents',
        hooks: './hooks.json',
        mcp: './mcp.json',
      },
    },
  })

  it('uses skill frontmatter description when present', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'))
    writeFileSync(
      join(root, 'skills', 'hint.md'),
      '---\ndescription: From frontmatter\n---\n# Title\nBody text.',
    )
    const skill = loadPluginSkills([bundle(root, false)])[0]?.skill
    expect(skill?.description).toBe('From frontmatter')
  })

  it('loads directory skills from skills/<name>/SKILL.md', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills', 'commit-message'), { recursive: true })
    writeFileSync(
      join(root, 'skills', 'commit-message', 'SKILL.md'),
      '# Commit\nWrite good commits.',
    )
    const skills = loadPluginSkills([bundle(root, false)])
    expect(skills[0]?.namespacedName).toBe('plugin:acme.kit:commit-message')
  })

  it('loads namespaced skills, commands, rules, agents, hooks, and mcp specs', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'))
    mkdirSync(join(root, 'rules'))
    mkdirSync(join(root, 'commands'))
    mkdirSync(join(root, 'agents'))
    writeFileSync(join(root, 'skills', 'lint.md'), '# Lint helper\nRun eslint.')
    writeFileSync(join(root, 'rules', 'ui.md'), '---\nalwaysApply: true\n---\nUse tokens.')
    writeFileSync(
      join(root, 'commands', 'review.md'),
      '---\ndescription: Review template\n---\nReview `$ARGUMENTS`.',
    )
    writeFileSync(
      join(root, 'agents', 'auditor.md'),
      formatAgentMarkdown({
        name: { 'en-US': 'Auditor', 'zh-CN': '审计' },
        description: { 'en-US': 'Audit', 'zh-CN': '审计' },
        instructions: 'Checklist.',
        model: { mode: 'inherit' },
        tools: { allow: ['read'] },
        skills: { allow: ['*'] },
        permissions: 'read-only',
        limits: {},
        context: { includeProjectInstructions: true, compaction: 'auto' },
        memory: { scopes: ['session'], write: 'never' },
      }),
    )
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({
        version: 1,
        hooks: [{ event: 'PostToolUse', command: 'pnpm lint' }],
      }),
    )
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'node', args: ['srv.js'] } } }),
    )

    const active = bundle(root, true)
    const skills = loadPluginSkills([active])
    expect(skills[0]?.namespacedName).toBe('plugin:acme.kit:lint')
    expect(skills[0]?.skill.description).toContain('Lint')

    const commands = loadPluginSlashCommands([active])
    expect(commands[0]?.name).toBe('kit:review')

    const rules = loadPluginScopedRuleEntries([active])
    expect(rules[0]?.relPath).toBe('plugin:acme.kit:rules/ui.md')
    expect(assemblePluginScopedRules([active])).toContain('Use tokens.')

    const agents = loadPluginAgents([active])
    expect(agents[0]?.agentId).toBe('plugin:acme.kit:auditor')

    expect(loadPluginHooks([active])).toHaveLength(1)
    expect(loadPluginMcpSpecs([active])[0]?.serverId).toBe('plugin:acme.kit')
  })

  it('skips executable hooks and mcp when not trusted', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({ hooks: [{ event: 'postToolUse', command: 'noop' }] }),
    )
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { docs: { command: 'node' } } }),
    )
    const active = bundle(root, false)
    expect(loadPluginHooks([active])).toEqual([])
    expect(loadPluginMcpSpecs([active])).toEqual([])
  })

  it('returns no active bundles when plugin service is missing', () => {
    expect(activeBundlesOf(undefined, 'p1')).toEqual([])
    expect(listPluginSkillEntries('/tmp', undefined)).toEqual([])
  })

  it('parses plugin agent ids', () => {
    expect(isPluginAgentId('plugin:acme.kit:auditor')).toBe(true)
    expect(isPluginAgentId('project:foo')).toBe(false)
    expect(parsePluginAgentId('plugin:acme.kit:auditor')).toEqual({
      pluginId: 'acme.kit',
      slug: 'auditor',
    })
    expect(parsePluginAgentId('plugin::bad')).toBeUndefined()
    expect(parsePluginAgentId('plugin:onlyslug')).toBeUndefined()
    expect(parsePluginAgentId('built-in')).toBeUndefined()
  })

  it('ignores invalid skill slugs and oversized files', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'), { recursive: true })
    writeFileSync(join(root, 'skills', '_invalid.md'), '# Bad')
    writeFileSync(join(root, 'skills', 'ok.md'), '# Ok\nBody')
    mkdirSync(join(root, 'skills', 'dir-skill'), { recursive: true })
    writeFileSync(join(root, 'skills', 'dir-skill', 'SKILL.md'), '# Dir skill')
    const slugs = listPluginSkillEntries(root, './skills').map((e) => e.slug)
    expect(slugs).toContain('ok')
    expect(slugs).toContain('dir-skill')
    expect(slugs).not.toContain('bad-slug')
    expect(
      loadPluginSkills([bundle(root, false)])
        .map((s) => s.namespacedName)
        .sort(),
    ).toEqual(['plugin:acme.kit:dir-skill', 'plugin:acme.kit:ok'])
  })

  it('loads path-scoped rules, skips broken commands, and parses mcp env', () => {
    const root = makeDir()
    mkdirSync(join(root, 'rules'))
    mkdirSync(join(root, 'commands'))
    writeFileSync(
      join(root, 'rules', 'paths.md'),
      '---\npaths:\n  - src/**\n---\nScoped rule body.',
    )
    writeFileSync(join(root, 'commands', 'broken.md'), '---\n[:\n---\nBody')
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({
        servers: {
          alpha: { command: 'node', args: ['a.js'], cwd: './srv', env: { FOO: 'bar', n: 1 } },
          beta: { command: 'node', args: ['b.js'] },
        },
      }),
    )
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: {
          rules: './rules',
          commands: './commands',
          mcp: './mcp.json',
        },
      },
    }
    const rules = loadPluginScopedRuleEntries([active])
    expect(rules[0]?.kind).toBe('path')
    expect(loadPluginSlashCommands([active])).toEqual([])
    const specs = loadPluginMcpSpecs([active])
    expect(specs).toHaveLength(2)
    expect(specs[0]?.spec.transport).toMatchObject({ env: { FOO: 'bar' } })
    expect(specs[1]?.serverId).toContain(':beta')
  })

  it('truncates oversized rule bodies', () => {
    const root = makeDir()
    mkdirSync(join(root, 'rules'))
    const big = 'word '.repeat(3_000)
    writeFileSync(join(root, 'rules', 'big.md'), `---\n---\n${big}`)
    const baseRules = bundle(root, false)
    const active = {
      ...baseRules,
      manifest: { ...baseRules.manifest, contributes: { rules: './rules' } },
    }
    const rules = loadPluginScopedRuleEntries([active])
    expect(rules[0]?.truncated).toBe(true)
    expect(rules[0]?.body).toContain('Truncated')
  })

  it('skips hooks when the hooks path is invalid', () => {
    const root = makeDir()
    const active = {
      ...bundle(root, true),
      manifest: { ...bundle(root, true).manifest, contributes: { hooks: '../escape' } },
    }
    expect(loadPluginHooks([active])).toEqual([])
  })

  it('preserves hook scope when already set', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({ hooks: [{ event: 'PostToolUse', command: 'noop', scope: 'project' }] }),
    )
    const baseHook = bundle(root, true)
    const active = {
      ...baseHook,
      manifest: { ...baseHook.manifest, contributes: { hooks: './hooks.json' } },
    }
    expect(loadPluginHooks([active])[0]?.scope).toBe('project')
  })

  it('activeBundlesOf tolerates missing service', () => {
    expect(activeBundlesOf(undefined, 'p1')).toEqual([])
    const bundles = [bundle(makeDir(), false)]
    expect(activeBundlesOf({ activeBundles: (id) => (id === 'p1' ? bundles : []) }, 'p1')).toEqual(
      bundles,
    )
  })

  it('skips invalid contribution paths and broken mcp json', () => {
    const root = makeDir()
    const base = bundle(root, true)
    const active: ActivePluginBundle = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: {
          skills: '../escape',
          hooks: '../hooks.json',
          mcp: './missing-mcp.json',
        },
      },
    }
    writeFileSync(join(root, 'bad-mcp.json'), '{')
    const brokenMcp = {
      ...active,
      manifest: { ...active.manifest, contributes: { mcp: './bad-mcp.json' } },
    }
    expect(loadPluginSkills([active])).toEqual([])
    expect(loadPluginHooks([active])).toEqual([])
    expect(loadPluginMcpSpecs([brokenMcp])).toEqual([])
  })

  it('skips invalid agents and honors rule descriptions', () => {
    const root = makeDir()
    mkdirSync(join(root, 'agents'))
    writeFileSync(join(root, 'agents', 'broken.md'), 'not an agent')
    writeFileSync(
      join(root, 'agents', 'good.md'),
      formatAgentMarkdown({
        name: { 'en-US': 'Good', 'zh-CN': '好' },
        description: { 'en-US': 'Good', 'zh-CN': '好' },
        instructions: 'Work.',
        model: { mode: 'inherit' },
        tools: { allow: ['read'] },
        skills: { allow: ['*'] },
        permissions: 'read-only',
        limits: {},
        context: { includeProjectInstructions: true, compaction: 'auto' },
        memory: { scopes: ['session'], write: 'never' },
      }),
    )
    mkdirSync(join(root, 'rules'))
    writeFileSync(
      join(root, 'rules', 'desc.md'),
      '---\ndescription: UI tokens\nalwaysApply: true\n---\nUse design tokens.',
    )
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: { agents: './agents', rules: './rules' },
      },
    }
    expect(loadPluginAgents([active]).map((e) => e.slug)).toEqual(['good'])
    const rules = loadPluginScopedRuleEntries([active])
    expect(rules[0]?.description).toBe('UI tokens')
    expect(assemblePluginScopedRules([active])).toContain('Use design tokens.')
  })

  it('loads single-server mcp id without suffix', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { only: { command: 'node', args: ['srv.js'] } } }),
    )
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { mcp: './mcp.json' } },
    }
    expect(loadPluginMcpSpecs([active])[0]?.serverId).toBe('plugin:acme.kit')
  })

  it('covers slash command modes, empty rules, and mcp entries without commands', () => {
    const root = makeDir()
    mkdirSync(join(root, 'commands'))
    mkdirSync(join(root, 'rules'))
    writeFileSync(
      join(root, 'commands', 'plan.md'),
      '---\ndescription: Plan it\nargument-hint: files\nmode: plan\n---\nPlan `$ARGUMENTS`.',
    )
    writeFileSync(join(root, 'rules', 'empty.md'), '---\n---\n   ')
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({
        mcpServers: { bad: { args: ['a'] }, ok: { command: 'node' } },
      }),
    )
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: { commands: './commands', rules: './rules', mcp: './mcp.json' },
      },
    }
    const commands = loadPluginSlashCommands([active])
    expect(commands[0]).toMatchObject({ name: 'kit:plan', mode: 'plan' })
    expect(loadPluginMcpSpecs([active]).map((s) => s.serverKey)).toEqual(['ok'])
  })

  it('ignores invalid mcp.json payloads', () => {
    const root = makeDir()
    writeFileSync(join(root, 'mcp.json'), '{not-json')
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { mcp: './mcp.json' } },
    }
    expect(loadPluginMcpSpecs([active])).toEqual([])
  })

  it('skips hooks when the hooks path is invalid', () => {
    const root = makeDir()
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { hooks: '../escape' } },
    }
    expect(loadPluginHooks([active])).toEqual([])
  })
})
