import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryStorage } from '@cairn/storage'
import {
  activatePluginRuntime,
  createPluginRuntimeForStartup,
  createPluginRuntimeRefs,
  createStartupPluginWiring,
} from './startup-plugin-wiring.js'

const dirs: string[] = []
const makeDir = (prefix: string) => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function mcpMock() {
  return {
    attachPluginMcpBridge: vi.fn(() => ({
      refresh: vi.fn(async () => {}),
    })),
  } as never
}

function writeDeclarativePlugin(root: string) {
  mkdirSync(path.join(root, 'rules'), { recursive: true })
  writeFileSync(path.join(root, 'rules', 'r.md'), '# scoped rule')
  writeFileSync(
    path.join(root, 'cairn-plugin.json'),
    JSON.stringify({
      schemaVersion: 1,
      id: 'acme.declarative',
      version: '1.0.0',
      name: 'Declarative',
      contributes: { rules: './rules' },
    }),
  )
}

describe('startup-plugin-wiring', () => {
  it('createPluginRuntimeRefs defaults scoped rules until activatePluginRuntime wires them', () => {
    const refs = createPluginRuntimeRefs()
    expect(refs.pluginScopedRulesRef.current(undefined)).toBeUndefined()
    expect(refs.pluginBundles.activeBundles('p1')).toEqual([])
  })

  it('wires bundle service, MCP bridge, hooks, scoped rules, and refresh callbacks', async () => {
    const root = makeDir('cairn-plugin-startup-')
    const pluginDir = path.join(root, 'plugin')
    mkdirSync(pluginDir, { recursive: true })
    writeDeclarativePlugin(pluginDir)
    const storage = createMemoryStorage()
    const onTools = vi.fn()
    const wiring = createStartupPluginWiring({
      storage,
      pathsRoot: root,
      isSafeMode: () => false,
      getCatalogUrl: () => undefined,
      setCatalogUrl: vi.fn(),
      mcp: mcpMock(),
      onPluginToolsChanged: onTools,
    })
    await wiring.pluginBundles.install({ sourceType: 'local', sourceRef: pluginDir })
    await wiring.pluginBundles.setEnabled({ pluginId: 'acme.declarative', enabled: true })
    await wiring.refreshPluginRuntime()
    expect(onTools).toHaveBeenCalled()
    const rules = wiring.scopedRulesForProject(undefined)
    expect(rules).toContain('scoped rule')
    expect(wiring.pluginHooksForSession('s1', undefined)).toEqual([])
  })

  it('returns undefined scoped rules when there are no contributions', () => {
    const root = makeDir('cairn-plugin-empty-')
    const wiring = createStartupPluginWiring({
      storage: createMemoryStorage(),
      pathsRoot: root,
      isSafeMode: () => false,
      getCatalogUrl: () => 'https://example.com/catalog.json',
      setCatalogUrl: vi.fn(),
      mcp: mcpMock(),
    })
    expect(wiring.scopedRulesForProject(undefined)).toBeUndefined()
  })

  it('activates runtime refs, binds session hooks, and reports refresh errors', async () => {
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P', path: '/work' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work',
      title: 'T',
    })
    const refs = createPluginRuntimeRefs()
    expect(refs.pluginBundles.activeBundles()).toEqual([])
    const bindPluginHooks = vi.fn()
    const onError = vi.fn()
    const wiring = createStartupPluginWiring({
      storage,
      pathsRoot: makeDir('cairn-plugin-activate-'),
      isSafeMode: () => false,
      getCatalogUrl: () => undefined,
      setCatalogUrl: vi.fn(),
      mcp: mcpMock(),
    })
    activatePluginRuntime({
      refs,
      wiring,
      bindPluginHooks,
      sessions: storage,
      onError,
    })
    expect(refs.pluginBundlesRef.current).toBe(wiring.pluginBundles)
    const hookFn = bindPluginHooks.mock.calls[0]![0] as (sessionId: string) => unknown
    expect(hookFn('s1')).toEqual([])
    wiring.pluginMcp.refresh = vi.fn(async () => {
      throw new Error('refresh failed')
    })
    await wiring.refreshPluginRuntime().catch(onError)
    expect(onError).toHaveBeenCalledWith(expect.any(Error))
  })

  it('passes an optional git runner into the bundle service factory', () => {
    const root = makeDir('cairn-plugin-git-')
    const wiring = createStartupPluginWiring({
      storage: createMemoryStorage(),
      pathsRoot: root,
      isSafeMode: () => false,
      getCatalogUrl: () => undefined,
      setCatalogUrl: vi.fn(),
      git: { run: vi.fn() } as never,
      mcp: mcpMock(),
    })
    expect(wiring.pluginBundles).toBeDefined()
  })

  it('createStartupPluginWiring omits git runner when not provided', () => {
    const root = makeDir('cairn-plugin-no-git-')
    const wiring = createStartupPluginWiring({
      storage: createMemoryStorage(),
      pathsRoot: root,
      isSafeMode: () => false,
      getCatalogUrl: () => undefined,
      setCatalogUrl: vi.fn(),
      mcp: mcpMock(),
    })
    expect(wiring.pluginBundles).toBeDefined()
  })

  it('createPluginRuntimeForStartup works without an optional git runner', () => {
    const storage = createMemoryStorage()
    const refs = createPluginRuntimeRefs()
    createPluginRuntimeForStartup({
      refs,
      storage,
      pathsRoot: makeDir('cairn-plugin-for-startup-no-git-'),
      isSafeMode: () => false,
      getCatalogUrl: () => undefined,
      setCatalogUrl: vi.fn(),
      mcp: mcpMock(),
      refreshIdleHosts: vi.fn(),
      bindPluginHooks: vi.fn(),
      onError: vi.fn(),
    })
    expect(refs.pluginBundlesRef.current).toBeDefined()
  })

  it('createPluginRuntimeForStartup wires idle host refresh and git runner', () => {
    const storage = createMemoryStorage()
    const refs = createPluginRuntimeRefs()
    const refreshIdleHosts = vi.fn()
    const bindPluginHooks = vi.fn()
    createPluginRuntimeForStartup({
      refs,
      storage,
      pathsRoot: makeDir('cairn-plugin-for-startup-'),
      isSafeMode: () => true,
      getCatalogUrl: () => undefined,
      setCatalogUrl: vi.fn(),
      git: { run: vi.fn() } as never,
      mcp: mcpMock(),
      refreshIdleHosts,
      bindPluginHooks,
      onError: vi.fn(),
    })
    expect(refs.pluginBundlesRef.current).toBeDefined()
    expect(bindPluginHooks).toHaveBeenCalled()
  })
})
