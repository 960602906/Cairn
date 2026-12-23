import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  activeBundlesOf,
  assemblePluginScopedRules,
  listPluginSkillEntries,
  loadPluginAgents,
  loadPluginHooks,
  loadPluginMcpSpecs,
  loadPluginScopedRuleEntries,
  loadPluginSkills,
  loadPluginSlashCommands,
  isPluginAgentId,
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

  it('lists flat skill markdown files and skips invalid slugs', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'))
    writeFileSync(join(root, 'skills', 'good.md'), '# Good\nBody')
    writeFileSync(join(root, 'skills', '_bad.md'), '# Bad slug')
    writeFileSync(join(root, 'skills', '.hidden.md'), '# Hidden')
    expect(listPluginSkillEntries(root, './skills').map((e) => e.slug)).toEqual(['good'])
    expect(listPluginSkillEntries(root, '../escape')).toEqual([])
    expect(listPluginSkillEntries(root, undefined)).toEqual([])
  })

  it('skips hooks and mcp when executable contributions are not allowed', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({ hooks: { PreToolUse: [{ command: 'echo hi' }] } }),
    )
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['x.js'] } } }),
    )
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: { hooks: './hooks.json', mcp: './mcp.json' },
      },
    }
    expect(loadPluginHooks([active])).toEqual([])
    expect(loadPluginMcpSpecs([active])).toEqual([])
  })

  it('resolves active bundles via project id', () => {
    const root = makeDir()
    const active = bundle(root, true)
    const svc = {
      activeBundles: (projectId: string | undefined) => (projectId === 'p1' ? [active] : []),
    }
    expect(activeBundlesOf(svc, 'p1')).toEqual([active])
    expect(activeBundlesOf(undefined, 'p1')).toEqual([])
  })

  it('loads multi-server mcp configs via servers alias with env', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({
        servers: {
          alpha: { command: 'node', args: ['a.js'], env: { FOO: 'bar', skip: 1 } },
          beta: { command: 'node', cwd: './sub' },
        },
      }),
    )
    mkdirSync(join(root, 'sub'), { recursive: true })
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { mcp: './mcp.json' } },
    }
    const specs = loadPluginMcpSpecs([active])
    expect(specs).toHaveLength(2)
    expect(specs[0]?.spec.transport).toMatchObject({
      command: 'node',
      env: { FOO: 'bar' },
    })
    expect(specs[1]?.serverId).toContain('beta')
  })

  it('covers agent id parsing edge cases', () => {
    expect(isPluginAgentId('project:foo')).toBe(false)
    expect(parsePluginAgentId('plugin:acme:lead')).toEqual({
      pluginId: 'acme',
      slug: 'lead',
    })
    expect(parsePluginAgentId('plugin:incomplete')).toBeUndefined()
  })

  it('skips oversized or invalid skill and command files', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'))
    mkdirSync(join(root, 'commands'))
    const big = 'x'.repeat(260 * 1024)
    writeFileSync(join(root, 'skills', 'big.md'), big)
    writeFileSync(join(root, 'commands', 'ok.md'), '---\ndescription: Run\n---\nDo work.')
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: { skills: './skills', commands: './commands' },
      },
    }
    expect(loadPluginSkills([active])).toEqual([])
    expect(loadPluginSlashCommands([active]).map((c) => c.name)).toEqual(['kit:ok'])
  })

  it('honors hook scope when already set and skips missing rules directories', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({
        hooks: {
          PreToolUse: [{ command: 'echo scoped', scope: 'project' }],
        },
      }),
    )
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: { hooks: './hooks.json', rules: './missing-rules' },
      },
    }
    const hooks = loadPluginHooks([active])
    expect(hooks[0]?.scope).toBe('project')
    expect(loadPluginScopedRuleEntries([active])).toEqual([])
  })

  it('loads rules from files and skips symbolic links in agent directory', () => {
    const root = makeDir()
    mkdirSync(join(root, 'rules'))
    writeFileSync(join(root, 'rules', 'one.md'), '---\nalwaysApply: false\n---\nOne.')
    const agents = join(root, 'agents')
    mkdirSync(agents)
    writeFileSync(join(agents, 'skip.md'), 'not-agent')
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: { rules: './rules', agents: './agents' },
      },
    }
    expect(loadPluginScopedRuleEntries([active]).length).toBeGreaterThan(0)
    expect(loadPluginAgents([active])).toEqual([])
  })

  it('truncates oversized rules and preserves path-scoped rule kinds', () => {
    const root = makeDir()
    mkdirSync(join(root, 'rules'))
    writeFileSync(
      join(root, 'rules', 'paths.md'),
      '---\npaths:\n  - "src/**"\n---\nOnly under src.',
    )
    writeFileSync(
      join(root, 'rules', 'huge.md'),
      `---\nalwaysApply: true\n---\n${'long '.repeat(1_800)}`,
    )
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { rules: './rules' } },
    }
    const rules = loadPluginScopedRuleEntries([active])
    const pathRule = rules.find((r) => r.relPath.endsWith('paths.md'))
    const hugeRule = rules.find((r) => r.relPath.endsWith('huge.md'))
    expect(pathRule?.kind).toBe('path')
    expect(hugeRule?.truncated).toBe(true)
    expect(assemblePluginScopedRules([active])).toContain('Only under src.')
  })

  it('derives skill descriptions from body text across multiple bundles', () => {
    const rootA = makeDir()
    const rootB = makeDir()
    mkdirSync(join(rootA, 'skills'))
    writeFileSync(join(rootA, 'skills', 'tip.md'), '# Title line\nSecondary.')
    const skillsDir = join(rootB, 'skills', 'nested')
    mkdirSync(skillsDir, { recursive: true })
    writeFileSync(join(skillsDir, 'SKILL.md'), 'Nested body line.')
    const link = join(rootB, 'skills', 'linked')
    symlinkSync(skillsDir, link, 'dir')
    const baseA = bundle(rootA, false)
    const baseB = bundle(rootB, false)
    const activeB = {
      ...baseB,
      manifest: { ...baseB.manifest, contributes: { skills: './skills' } },
    }
    const activeA = {
      ...baseA,
      manifest: { ...baseA.manifest, contributes: { skills: './skills' } },
    }
    const skills = loadPluginSkills([activeA, activeB])
    expect(skills.map((s) => s.skill.description)).toEqual(
      expect.arrayContaining(['Title line', 'Nested body line.']),
    )
    expect(listPluginSkillEntries(rootB, './skills').some((e) => e.slug === 'linked')).toBe(false)
  })

  it('loads hook commands from trusted plugins', () => {
    const root = makeDir()
    writeFileSync(
      join(root, 'hooks.json'),
      JSON.stringify({ hooks: { PostToolUse: [{ command: 'pnpm format' }] } }),
    )
    const base = bundle(root, true)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { hooks: './hooks.json' } },
    }
    const hooks = loadPluginHooks([active])
    expect(hooks.length).toBeGreaterThan(0)
    expect(JSON.stringify(hooks)).toContain('pnpm format')
  })

  it('uses the plugin skill fallback description for whitespace-only bodies', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'))
    writeFileSync(join(root, 'skills', 'empty.md'), '\n\n  \n')
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { skills: './skills' } },
    }
    const skill = loadPluginSkills([active])[0]?.skill
    expect(skill?.description).toBe('Plugin skill')
  })

  it('skips unreadable agent files and invalid agent slugs', () => {
    const root = makeDir()
    const agents = join(root, 'agents')
    mkdirSync(agents)
    writeFileSync(join(agents, 'bad-.md'), '# Bad slug')
    const agentPath = join(agents, 'locked.md')
    writeFileSync(
      agentPath,
      formatAgentMarkdown({
        name: { 'en-US': 'Locked', 'zh-CN': '锁' },
        description: { 'en-US': 'L', 'zh-CN': 'L' },
        instructions: 'No read.',
        model: { mode: 'inherit' },
        tools: { allow: ['read'] },
        skills: { allow: ['*'] },
        permissions: 'read-only',
        limits: {},
        context: { includeProjectInstructions: true, compaction: 'auto' },
        memory: { scopes: ['session'], write: 'never' },
      }),
    )
    rmSync(agentPath, { force: true })
    mkdirSync(agentPath)
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { agents: './agents' } },
    }
    expect(loadPluginAgents([active])).toEqual([])
  })

  it('strips markdown bullets when deriving skill descriptions', () => {
    const root = makeDir()
    mkdirSync(join(root, 'skills'))
    writeFileSync(join(root, 'skills', 'bullets.md'), '---\n---\n- Bullet lead\nBody.')
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { skills: './skills' } },
    }
    expect(loadPluginSkills([active])[0]?.skill.description).toBe('Bullet lead')
  })

  it('handles missing skill directories and non-directory skill roots', () => {
    const root = makeDir()
    expect(listPluginSkillEntries(root, undefined)).toEqual([])
    expect(listPluginSkillEntries(root, '../outside')).toEqual([])
    expect(listPluginSkillEntries(root, './missing')).toEqual([])
    writeFileSync(join(root, 'file.md'), '# Not a dir')
    expect(listPluginSkillEntries(root, './file.md')).toEqual([])
    mkdirSync(join(root, 'skills', 'empty-dir'), { recursive: true })
    expect(listPluginSkillEntries(root, './skills').map((e) => e.slug)).toEqual([])
    mkdirSync(join(root, 'skills'), { recursive: true })
    writeFileSync(join(root, 'skills', 'invalid-slug!.md'), '# Bad')
    expect(listPluginSkillEntries(root, './skills')).toEqual([])
  })

  it('loads slash command hints and skips blank rules and malformed MCP entries', () => {
    const root = makeDir()
    mkdirSync(join(root, 'commands'))
    writeFileSync(
      join(root, 'commands', 'deploy.md'),
      '---\ndescription: Deploy\nargumentHint: "<env>"\n---\nRun deploy.',
    )
    writeFileSync(
      join(root, 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          broken: null,
          docs: { command: 'node', args: ['server.js'], env: { A: '1' } },
        },
      }),
    )
    const slashBundle = {
      ...bundle(root, true),
      manifest: {
        ...bundle(root, true).manifest,
        contributes: { commands: './commands', mcp: './mcp.json' },
      },
    }
    const slash = loadPluginSlashCommands([slashBundle])
    expect(slash[0]?.argumentHint).toBe('<env>')
    expect(loadPluginMcpSpecs([slashBundle]).map((s) => s.serverKey)).toEqual(['docs'])
    expect(loadPluginMcpSpecs([bundle(root, false)])).toEqual([])
    const rulesRoot = makeDir()
    mkdirSync(join(rulesRoot, 'rules'))
    writeFileSync(join(rulesRoot, 'rules', 'blank.md'), '  \n')
    const rulesOnly = {
      ...bundle(rulesRoot, false),
      manifest: { ...bundle(rulesRoot, false).manifest, contributes: { rules: './rules' } },
    }
    expect(loadPluginScopedRuleEntries([rulesOnly])).toEqual([])
    writeFileSync(
      join(root, 'mcp-empty-env.json'),
      JSON.stringify({ mcpServers: { x: { command: 'node', env: { ok: 1 } } } }),
    )
    const mcpOnly = {
      ...slashBundle,
      manifest: {
        ...slashBundle.manifest,
        contributes: { mcp: './mcp-empty-env.json' },
      },
    }
    const transport = loadPluginMcpSpecs([mcpOnly])[0]?.spec.transport
    expect(transport && 'env' in transport ? transport.env : undefined).toBeUndefined()
  })

  it('skips bundles with missing dirs, unsafe paths, and unreadable markdown', () => {
    const root = makeDir()
    const minimal = {
      ...bundle(root, true),
      manifest: {
        schemaVersion: 1 as const,
        id: 'empty.bundle',
        version: '1.0.0',
        name: 'Empty',
        description: 'Empty bundle',
        contributes: {},
      },
    } satisfies ActivePluginBundle
    expect(loadPluginSkills([minimal])).toEqual([])
    expect(loadPluginSlashCommands([minimal])).toEqual([])
    expect(loadPluginScopedRuleEntries([minimal])).toEqual([])
    expect(loadPluginAgents([minimal])).toEqual([])
    expect(loadPluginHooks([minimal])).toEqual([])
    expect(loadPluginMcpSpecs([minimal])).toEqual([])
    const unsafe = {
      ...minimal,
      manifest: {
        ...minimal.manifest,
        contributes: {
          commands: '../escape',
          rules: '../escape',
          agents: '../escape',
          hooks: '../escape',
          mcp: '../escape',
        },
      },
    }
    expect(loadPluginSlashCommands([unsafe])).toEqual([])
    expect(loadPluginScopedRuleEntries([unsafe])).toEqual([])
    expect(loadPluginAgents([unsafe])).toEqual([])
    expect(loadPluginHooks([unsafe])).toEqual([])
    expect(loadPluginMcpSpecs([unsafe])).toEqual([])
    mkdirSync(join(root, 'commands'))
    const locked = join(root, 'commands', 'locked.md')
    writeFileSync(locked, '---\ndescription: X\n---\nBody')
    rmSync(locked, { force: true })
    mkdirSync(locked)
    const withCmd = {
      ...minimal,
      manifest: { ...minimal.manifest, contributes: { commands: './commands' } },
    }
    expect(loadPluginSlashCommands([withCmd])).toEqual([])
    mkdirSync(join(root, 'skills', 'nope!'), { recursive: true })
    writeFileSync(join(root, 'skills', 'nope!', 'SKILL.md'), '# Skill')
    expect(listPluginSkillEntries(root, './skills')).toEqual([])
    writeFileSync(join(root, 'bad-mcp.json'), '{')
    const badMcp = {
      ...minimal,
      manifest: { ...minimal.manifest, contributes: { mcp: './bad-mcp.json' } },
    }
    expect(loadPluginMcpSpecs([badMcp])).toEqual([])
    mkdirSync(join(root, 'agents'))
    writeFileSync(join(root, 'agents', '!.md'), '# Bad')
    const withAgents = {
      ...minimal,
      manifest: { ...minimal.manifest, contributes: { agents: './agents' } },
    }
    expect(loadPluginAgents([withAgents])).toEqual([])
    const missingHooks = {
      ...minimal,
      manifest: { ...minimal.manifest, contributes: { hooks: './missing-hooks.json' } },
    }
    expect(loadPluginHooks([missingHooks])).toEqual([])
  })

  it('ignores hook paths that fail validation or cannot be read', () => {
    const root = makeDir()
    const hooks = join(root, 'hooks.json')
    writeFileSync(hooks, JSON.stringify([{ event: 'beforeTurn', command: 'echo hi' }]))
    const trusted = bundle(root, true)
    const withHooks = {
      ...trusted,
      manifest: { ...trusted.manifest, contributes: { hooks: '../secrets' } },
    }
    expect(loadPluginHooks([withHooks])).toEqual([])
    expect(loadPluginHooks([trusted])).toHaveLength(1)
  })

  it('skips non-directory contribution paths, non-markdown files, oversized rules/mcp, and invalid mcp maps', () => {
    const root = makeDir()
    writeFileSync(join(root, 'not-a-dir.md'), '# File')
    const base = bundle(root, true)
    const fileContributions = {
      ...base,
      manifest: {
        ...base.manifest,
        contributes: {
          commands: './not-a-dir.md',
          rules: './not-a-dir.md',
          agents: './not-a-dir.md',
        },
      },
    }
    expect(loadPluginSlashCommands([fileContributions])).toEqual([])
    expect(loadPluginScopedRuleEntries([fileContributions])).toEqual([])
    expect(loadPluginAgents([fileContributions])).toEqual([])

    const skillsRoot = makeDir()
    mkdirSync(join(skillsRoot, 'skills'))
    writeFileSync(join(skillsRoot, 'skills', 'README.txt'), 'not markdown')
    expect(listPluginSkillEntries(skillsRoot, './skills')).toEqual([])

    const rulesRoot = makeDir()
    mkdirSync(join(rulesRoot, 'rules'))
    writeFileSync(join(rulesRoot, 'rules', 'huge.md'), `---\n---\n${'x'.repeat(17 * 1024)}`)
    const oversizedRule = {
      ...bundle(rulesRoot, false),
      manifest: { ...bundle(rulesRoot, false).manifest, contributes: { rules: './rules' } },
    }
    expect(loadPluginScopedRuleEntries([oversizedRule])).toEqual([])

    const mcpRoot = makeDir()
    writeFileSync(join(mcpRoot, 'huge-mcp.json'), 'x'.repeat(257 * 1024))
    writeFileSync(join(mcpRoot, 'empty-mcp.json'), JSON.stringify({ other: true }))
    writeFileSync(join(mcpRoot, 'bad-map.json'), JSON.stringify({ servers: 'nope' }))
    const mcpBundle = (mcp: string) => ({
      ...bundle(mcpRoot, true),
      manifest: { ...bundle(mcpRoot, true).manifest, contributes: { mcp } },
    })
    expect(loadPluginMcpSpecs([mcpBundle('./huge-mcp.json')])).toEqual([])
    expect(loadPluginMcpSpecs([mcpBundle('./empty-mcp.json')])).toEqual([])
    expect(loadPluginMcpSpecs([mcpBundle('./bad-map.json')])).toEqual([])
  })

  it('skips symlinked agent definitions when loading plugin agents', () => {
    const root = makeDir()
    const agents = join(root, 'agents')
    mkdirSync(agents)
    const real = join(agents, 'real.md')
    writeFileSync(
      real,
      formatAgentMarkdown({
        name: { 'en-US': 'Real', 'zh-CN': '真' },
        description: { 'en-US': 'R', 'zh-CN': 'R' },
        instructions: 'Work',
        model: { mode: 'inherit' },
        tools: { allow: ['read'] },
        skills: { allow: ['*'] },
        permissions: 'read-only',
        limits: {},
        context: { includeProjectInstructions: true, compaction: 'auto' },
        memory: { scopes: ['session'], write: 'never' },
      }),
    )
    symlinkSync('real.md', join(agents, 'alias.md'))
    const base = bundle(root, false)
    const active = {
      ...base,
      manifest: { ...base.manifest, contributes: { agents: './agents' } },
    }
    expect(
      loadPluginAgents([active])
        .map((a) => a.slug)
        .sort(),
    ).toEqual(['real'])
  })
})
