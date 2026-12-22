import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  assemblePluginScopedRules,
  loadPluginAgents,
  loadPluginHooks,
  loadPluginMcpSpecs,
  loadPluginScopedRuleEntries,
  loadPluginSkills,
  loadPluginSlashCommands,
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
})
