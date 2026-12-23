import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import { createAgentProjectBridge } from './agent-project-bridge.js'
import { formatAgentMarkdown } from './agent-markdown.js'
import type { ActivePluginBundle } from './plugin-bundle-contributions.js'

const trust = (trusted: boolean) =>
  ({
    isTrusted: () => trusted,
    configStatus: () => ({}),
  }) as never

describe('agent-project-bridge（M13-05）', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  it('handles non-project ids and empty entry queries', () => {
    const storage = createMemoryStorage({ now: () => 1_000 })
    const bridge = createAgentProjectBridge({
      storage,
      workspaceTrust: trust(true),
      now: () => 1_000,
      isBuiltin: (agentId) => agentId === 'builtin.coder',
    })
    expect(bridge.meta('user.custom')).toEqual({})
    expect(bridge.meta('project:p1:missing')).toEqual({
      projectId: 'p1',
      filePath: '.cairn/agents/missing.md',
      shadowed: false,
    })
    expect(bridge.entriesFor({})).toEqual([])
    expect(bridge.readonlyAgent('builtin.coder')).toBe(true)
    expect(bridge.readonlyAgent('user.custom')).toBe(false)
    bridge.ensure('user.custom')
    bridge.ensure('project:p1')
    expect(storage.agents.get('project:p1')).toBeUndefined()
    storage.agents.create({ agentId: 'project:p1:existing', source: 'project' })
    bridge.ensure('project:p1:existing')
    expect(storage.agents.versions('project:p1:existing')).toEqual([])
  })

  it('lists and syncs plugin agents from active bundles (M16-01)', () => {
    const root = mkdtempSync(join(tmpdir(), 'cairn-bridge-plugin-'))
    dirs.push(root)
    mkdirSync(join(root, 'agents'))
    writeFileSync(
      join(root, 'agents', 'helper.md'),
      formatAgentMarkdown({
        name: { 'en-US': 'Helper', 'zh-CN': '助手' },
        description: { 'en-US': 'Help', 'zh-CN': '帮助' },
        instructions: 'Do work.',
        model: { mode: 'inherit' },
        tools: { allow: ['read'] },
        skills: { allow: ['*'] },
        permissions: 'read-only',
        limits: {},
        context: { includeProjectInstructions: true, compaction: 'auto' },
        memory: { scopes: ['session'], write: 'never' },
      }),
    )
    const active: ActivePluginBundle = {
      pluginId: 'acme.kit',
      installPath: root,
      executableAllowed: false,
      capabilities: {
        skills: [],
        rules: [],
        commands: [],
        agents: ['helper'],
        hookCommands: [],
        mcpServers: [],
        hasExecutable: false,
      },
      manifest: {
        schemaVersion: 1,
        id: 'acme.kit',
        version: '1.0.0',
        name: 'Kit',
        description: 'Kit',
        contributes: { agents: './agents' },
      },
    }
    const storage = createMemoryStorage({ now: () => 2_000 })
    const bridge = createAgentProjectBridge({
      storage,
      workspaceTrust: trust(true),
      now: () => 2_000,
      isBuiltin: () => false,
      pluginBundles: { activeBundles: () => [active] },
    })
    expect(bridge.pluginEntriesFor({ projectId: 'p1' }).map((e) => e.agentId)).toEqual([
      'plugin:acme.kit:helper',
    ])
    expect(bridge.readonlyAgent('plugin:acme.kit:helper')).toBe(true)
    bridge.ensure('plugin:acme.kit:helper')
    expect(storage.agents.get('plugin:acme.kit:helper')?.source).toBe('imported')
    expect(bridge.pluginMeta('plugin:acme.kit:helper', 'p1').filePath).toContain('helper.md')
  })
})
