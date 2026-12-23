import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStartupHookWiring } from './startup-hook-wiring.js'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('createStartupHookWiring', () => {
  it('calls bindRefreshHooks when a hook is toggled', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-startup-hooks-'))
    dirs.push(dir)
    writeFileSync(
      path.join(dir, 'hooks.json'),
      JSON.stringify([{ event: 'beforeTurn', command: 'echo hi' }]),
    )
    const refresh = vi.fn()
    const { hookSettings, bindRefreshHooks } = createStartupHookWiring({
      pathsRoot: dir,
      storage: { sessions: { get: () => undefined }, projects: { get: () => undefined } } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
    })
    bindRefreshHooks(refresh)
    const entry = hookSettings.list({}).groups[0]!.entries[0]!
    hookSettings.setEnabled({
      hookId: entry.hookId,
      fingerprint: entry.fingerprint!,
      enabled: false,
    })
    expect(refresh).toHaveBeenCalledWith(undefined)
  })

  it('passes session id to refresh when toggling in a session', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-startup-hooks-'))
    dirs.push(dir)
    const workspace = path.join(dir, 'ws')
    mkdirSync(path.join(workspace, '.cairn'), { recursive: true })
    writeFileSync(
      path.join(workspace, '.cairn', 'hooks.json'),
      JSON.stringify([{ event: 'afterTurn', command: 'echo done' }]),
    )
    const refresh = vi.fn()
    const { hookSettings, bindRefreshHooks } = createStartupHookWiring({
      pathsRoot: dir,
      storage: {
        sessions: {
          get: () => ({ sessionId: 's1', projectId: 'p1', workspacePath: workspace }),
        },
        projects: {
          get: () => ({ projectId: 'p1', name: 'P', path: workspace, trustState: 'trusted' }),
        },
      } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
    })
    bindRefreshHooks(refresh)
    const entry = hookSettings.list({ sessionId: 's1' }).groups[1]!.entries[0]!
    hookSettings.setEnabled({
      sessionId: 's1',
      hookId: entry.hookId,
      fingerprint: entry.fingerprint!,
      enabled: false,
    })
    expect(refresh).toHaveBeenCalledWith(['s1'])
  })

  it('merges plugin hooks registered via bindPluginHooks', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-startup-hooks-plugin-'))
    dirs.push(dir)
    writeFileSync(path.join(dir, 'hooks.json'), '[]')
    const pluginHook = { event: 'beforeTurn' as const, command: 'echo plugin' }
    const { hookAdmin, bindPluginHooks } = createStartupHookWiring({
      pathsRoot: dir,
      storage: { sessions: { get: () => undefined }, projects: { get: () => undefined } } as never,
      revealPath: vi.fn(),
      safeMode: () => false,
    })
    bindPluginHooks(() => [pluginHook])
    expect(hookAdmin.configsForSession('s1')).toEqual(
      expect.arrayContaining([expect.objectContaining({ command: 'echo plugin' })]),
    )
  })

  it('revealFile returns an empty object after opening the config', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'cairn-startup-hooks-'))
    dirs.push(dir)
    writeFileSync(path.join(dir, 'hooks.json'), '[]')
    const revealPath = vi.fn()
    const { hookSettings } = createStartupHookWiring({
      pathsRoot: dir,
      storage: { sessions: { get: () => undefined }, projects: { get: () => undefined } } as never,
      revealPath,
      safeMode: () => false,
    })
    expect(hookSettings.revealFile({ source: 'global' })).toEqual({})
    expect(revealPath).toHaveBeenCalled()
  })
})
