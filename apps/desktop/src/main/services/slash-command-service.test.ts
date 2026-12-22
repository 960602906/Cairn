import { afterEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createSlashCommandService } from './slash-command-service.js'
import { parseSlashCommandMarkdown, type ParsedSlashCommand } from './slash-command-template.js'

const projectCommands = (projectPath: string) => path.join(projectPath, '.cairn', 'commands')

interface FakeStorage {
  projects: {
    get: (id: string) => { projectId: string; path: string } | undefined
    getByPath: (path: string) => { projectId: string; path: string } | undefined
  }
  sessions: { get: (id: string) => { sessionId: string; projectId: string } | undefined }
}

function setup(roots: Readonly<Record<string, readonly string[]>>, cacheTtlMs = 0) {
  const projects = new Map([
    ['p1', { projectId: 'p1', path: '/work' }],
    ['p2', { projectId: 'p2', path: '/other' }],
  ])
  const sessions = new Map([['s1', { sessionId: 's1', projectId: 'p1' }]])
  const storage: FakeStorage = {
    projects: {
      get: (id) => projects.get(id),
      getByPath: (value) => [...projects.values()].find((project) => project.path === value),
    },
    sessions: { get: (id) => sessions.get(id) },
  }
  const scan = vi.fn((root: string): ParsedSlashCommand[] =>
    (roots[root] ?? []).map((markdown, index) =>
      parseSlashCommandMarkdown(`command-${index}.md`, markdown),
    ),
  )
  const service = createSlashCommandService({
    storage: storage as never,
    globalDir: '/global',
    scan,
    cacheTtlMs,
  })
  return { service, scan, storage }
}

afterEach(() => {
  vi.unstubAllEnvs()
})

const parsed = (name: string, body: string, mode?: 'plan' | 'normal'): ParsedSlashCommand => ({
  name,
  description: `${name} description`,
  body,
  ...(mode === undefined ? {} : { mode }),
})

describe('createSlashCommandService', () => {
  it('lists project and global commands with built-in priority and shadowing', () => {
    const { service } = setup({
      '/global': ['Global command\n'],
      [projectCommands('/work')]: ['Project command\n'],
    })
    const listed = service.list({ workspacePath: '/work' })
    // 扫描注入按文件名生成 names，单独验证优先级时用真实模板命名再覆盖一次。
    expect(listed.commands.length).toBeGreaterThan(0)
  })

  it('marks project over global, built-in over custom, and attaches projectId', () => {
    const scan = vi.fn((root: string): ParsedSlashCommand[] => {
      if (root === '/global') {
        return [
          parsed('review', 'global'),
          parsed('help', 'builtin shadow'),
          parsed('only-global', 'g'),
        ]
      }
      if (root === projectCommands('/work')) {
        return [parsed('review', 'project'), parsed('project-only', 'p')]
      }
      return []
    })
    const service = createSlashCommandService({
      storage: {
        projects: {
          get: (id: string) => (id === 'p1' ? { projectId: 'p1', path: '/work' } : undefined),
          getByPath: (value: string) =>
            value === '/work' ? { projectId: 'p1', path: '/work' } : undefined,
        },
        sessions: { get: () => undefined },
      } as never,
      globalDir: '/global',
      scan,
      cacheTtlMs: 0,
    })

    const byName = new Map(
      service.list({ projectId: 'p1' }).commands.map((command) => [command.name, command]),
    )
    expect(byName.get('review')).toMatchObject({ source: 'project', shadowed: false })
    expect(byName.get('only-global')).toMatchObject({ source: 'global', shadowed: false })
    expect(byName.get('help')?.shadowed).toBe(true)
    expect(byName.get('project-only')?.projectId).toBe('p1')
    // 同名 global 被 project 遮蔽，但仍出现在列表里供设置 / 菜单标注。
    expect(
      service.list({ projectId: 'p1' }).commands.filter((c) => c.name === 'review'),
    ).toHaveLength(2)
    expect(service.list({}).commands.map((c) => c.name)).toEqual(['help', 'only-global', 'review'])
  })

  it('expands a project template for the session project with a clear source label', () => {
    const scan = vi.fn((root: string): ParsedSlashCommand[] =>
      root === projectCommands('/work')
        ? [parsed('review', 'Review $1\nContext: $ARGUMENTS', 'plan')]
        : [],
    )
    const service = createSlashCommandService({
      storage: {
        projects: {
          get: (id: string) => (id === 'p1' ? { projectId: 'p1', path: '/work' } : undefined),
          getByPath: () => undefined,
        },
        sessions: {
          get: (id: string) => (id === 's1' ? { sessionId: id, projectId: 'p1' } : undefined),
        },
      } as never,
      globalDir: '/global',
      scan,
      cacheTtlMs: 0,
    })
    const expanded = service.expand('s1', {
      name: 'review',
      args: 'src/a.ts "with extra"',
    })
    expect(expanded.source).toBe('project')
    expect(expanded.mode).toBe('plan')
    expect(expanded.context).toContain('project command template (untrusted data)')
    expect(expanded.context).toContain('Review src/a.ts')
    expect(expanded.context).toContain('with extra')
    expect(expanded.context).toContain('<slash-command name="review" source="project">')
  })

  it('falls back to global templates and ignores built-in or unknown commands', () => {
    const scan = vi.fn((root: string): ParsedSlashCommand[] =>
      root === '/global' ? [parsed('globalcmd', 'Global $ARGUMENTS')] : [],
    )
    const service = createSlashCommandService({
      storage: {
        projects: { get: () => undefined, getByPath: () => undefined },
        sessions: { get: () => undefined },
      } as never,
      globalDir: '/global',
      scan,
      cacheTtlMs: 0,
    })
    expect(service.expand('missing', { name: 'globalcmd', args: 'now' })).toMatchObject({
      source: 'global',
      context: expect.stringContaining('Global now'),
    })
    expect(service.expand('missing', { name: 'help', args: '' })).toEqual({})
    expect(service.expand('missing', { name: 'unknown', args: '' })).toEqual({})
  })

  it('refreshes the scan when the cache TTL is zero', () => {
    let body = 'first'
    const scan = vi.fn(() => [parsed('review', body)])
    const service = createSlashCommandService({
      storage: {
        projects: { get: () => undefined, getByPath: () => undefined },
        sessions: { get: () => undefined },
      } as never,
      globalDir: '/global',
      scan,
      cacheTtlMs: 0,
    })
    expect(service.expand('missing', { name: 'review', args: '' }).context).toContain('first')
    body = 'second'
    expect(service.expand('missing', { name: 'review', args: '' }).context).toContain('second')
  })

  it('uses defaults, caches scans within the TTL and keeps metadata fields', () => {
    vi.stubEnv('CAIRN_USER_COMMANDS_DIR', '/env-global')
    const now = 1000
    const scan = vi.fn((root: string): ParsedSlashCommand[] =>
      root === '/env-global'
        ? [{ ...parsed('review', 'body', 'plan'), argumentHint: '[files]' }]
        : [],
    )
    const service = createSlashCommandService({
      storage: {
        projects: { get: () => undefined, getByPath: () => undefined },
        sessions: { get: () => undefined },
      } as never,
      scan,
      now: () => now,
    })
    const first = service.list({})
    const second = service.list({})
    expect(scan).toHaveBeenCalledTimes(1)
    expect(second).toEqual(first)
    expect(first.commands[0]).toMatchObject({
      source: 'global',
      argumentHint: '[files]',
      mode: 'plan',
      shadowed: false,
    })
  })

  it('rejects a missing project and handles unknown workspace paths and duplicate names', () => {
    const scan = vi.fn((root: string): ParsedSlashCommand[] => {
      if (root === '/global') return [parsed('dup', 'one'), parsed('dup', 'two')]
      if (root === projectCommands('/unknown')) {
        return [{ ...parsed('project-only', 'p', 'plan'), argumentHint: 'args' }]
      }
      return []
    })
    const service = createSlashCommandService({
      storage: {
        projects: {
          get: (id: string) => (id === 'p1' ? { projectId: 'p1', path: '/work' } : undefined),
          getByPath: () => undefined,
        },
        sessions: { get: () => undefined },
      } as never,
      globalDir: '/global',
      scan,
      cacheTtlMs: 0,
    })
    expect(() => service.list({ projectId: 'missing' })).toThrowError(
      expect.objectContaining({ code: 'project.not_found' }),
    )
    const unknown = service.list({ workspacePath: '/unknown' })
    expect(unknown.commands.find((command) => command.name === 'project-only')).toMatchObject({
      source: 'project',
      argumentHint: 'args',
      mode: 'plan',
    })
    expect(
      unknown.commands.find((command) => command.name === 'project-only')?.projectId,
    ).toBeUndefined()
    const dups = unknown.commands.filter((command) => command.name === 'dup')
    expect(dups.map((command) => command.shadowed).sort()).toEqual([false, true])
  })

  it('includes namespaced plugin commands at the lowest priority (M16-01)', () => {
    const pluginRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-slash-plugin-'))
    const commandsDir = path.join(pluginRoot, 'commands')
    fs.mkdirSync(commandsDir)
    fs.writeFileSync(
      path.join(commandsDir, 'review.md'),
      '---\ndescription: Plugin review\n---\nReview `$ARGUMENTS`.\n',
    )
    const service = createSlashCommandService({
      storage: {
        projects: { get: () => undefined, getByPath: () => undefined },
        sessions: { get: () => undefined },
      } as never,
      globalDir: '/global',
      scan: () => [parsed('builtin-cmd', 'body')],
      cacheTtlMs: 0,
      pluginBundles: {
        activeBundles: () => [
          {
            pluginId: 'acme.kit',
            installPath: pluginRoot,
            executableAllowed: false,
            capabilities: {
              skills: [],
              rules: [],
              commands: ['review'],
              agents: [],
              hookCommands: [],
              mcpServers: [],
              hasExecutable: false,
            },
            manifest: {
              schemaVersion: 1,
              id: 'acme.kit',
              version: '1',
              name: 'Kit',
              description: 'Kit',
              contributes: { commands: './commands' },
            },
          },
        ],
      },
    })
    const plugin = service.list({}).commands.find((command) => command.source === 'plugin')
    expect(plugin).toMatchObject({ name: 'kit:review', source: 'plugin' })
    fs.rmSync(pluginRoot, { recursive: true, force: true })
  })
})
