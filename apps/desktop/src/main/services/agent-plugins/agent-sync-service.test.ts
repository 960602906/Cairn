import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import { AGENT_PLUGIN_STATE_FILE, createAgentSyncService } from './agent-sync-service.js'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-agent-sync-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('agent plugin sync (ADR-0057)', () => {
  it('installs official catalog entries and remembers uninstall', async () => {
    const catalog = {
      list: vi.fn(async () => ({
        source: 'x',
        plugins: [
          { id: 'agent-explorer', source: 'official' as const, name: { 'en-US': 'E' } },
          { id: 'other', source: 'third-party' as const, name: { 'en-US': 'O' } },
        ],
      })),
      preview: vi.fn(async ({ id }: { id: string }) => ({
        sha256: `hash-${id}`,
        replaces: false,
        plugin: { id, name: id, displayName: { 'en-US': id }, origin: 'official' as const },
      })),
      install: vi.fn(async () => ({
        installed: true,
        replaces: false,
        plugin: {
          id: 'agent-explorer',
          name: 'x',
          displayName: { 'en-US': 'x' },
          origin: 'official',
        },
      })),
    }
    const plugins = {
      list: vi.fn(() => ({ plugins: [] as { id: string }[], skipped: [] })),
      remove: vi.fn(),
    }
    const sync = createAgentSyncService({
      dir,
      catalog: catalog as never,
      plugins: plugins as never,
    })

    const first = await sync.syncOfficial()
    expect(first).toEqual({ installed: ['agent-explorer'] })
    expect(catalog.install).toHaveBeenCalledWith({
      id: 'agent-explorer',
      sha256: 'hash-agent-explorer',
    })

    plugins.list.mockReturnValue({ plugins: [{ id: 'agent-explorer' }], skipped: [] })
    const second = await sync.syncOfficial()
    expect(second).toEqual({ installed: [] })

    sync.markUninstalled('agent-explorer')
    plugins.list.mockReturnValue({ plugins: [], skipped: [] })
    const skipped = await sync.syncOfficial()
    expect(skipped).toEqual({ installed: [] })

    sync.clearUninstalled('agent-explorer')
    const again = await sync.syncOfficial()
    expect(again.installed).toEqual(['agent-explorer'])

    const state = JSON.parse(fs.readFileSync(path.join(dir, AGENT_PLUGIN_STATE_FILE), 'utf8'))
    expect(state.uninstalledOfficial).toEqual([])
  })

  it('installs when team-imported agents left the id unoccupied', async () => {
    const catalog = {
      list: vi.fn(async () => ({
        source: 'x',
        plugins: [
          { id: 'agent-explorer', source: 'official' as const, name: { 'en-US': 'E' } },
          { id: 'agent-reviewer', source: 'official' as const, name: { 'en-US': 'R' } },
        ],
      })),
      preview: vi.fn(async ({ id }: { id: string }) => ({
        sha256: `hash-${id}`,
        replaces: false,
        plugin: { id, name: id, displayName: { 'en-US': id }, origin: 'official' as const },
      })),
      install: vi.fn(async ({ id }: { id: string }) => ({
        installed: true,
        replaces: false,
        plugin: { id, name: id, displayName: { 'en-US': id }, origin: 'official' },
      })),
    }
    const plugins = {
      list: vi.fn(() => ({ plugins: [] as { id: string }[], skipped: [] })),
      remove: vi.fn(),
    }
    const sync = createAgentSyncService({
      dir,
      catalog: catalog as never,
      plugins: plugins as never,
      userAgentOccupied: () => false,
    })
    expect(await sync.syncOfficial()).toEqual({
      installed: ['agent-explorer', 'agent-reviewer'],
    })
    expect(catalog.install).toHaveBeenCalledTimes(2)
  })

  it('skips user-occupied ids and returns catalog errors without throwing', async () => {
    const catalog = {
      list: vi
        .fn()
        .mockResolvedValueOnce({
          source: 'x',
          plugins: [{ id: 'agent-explorer', source: 'official' as const, name: { 'en-US': 'E' } }],
        })
        .mockRejectedValueOnce(new RpcError('agents.catalog.unreachable')),
      preview: vi.fn(),
      install: vi.fn(),
    }
    const sync = createAgentSyncService({
      dir,
      catalog: catalog as never,
      plugins: {
        list: () => ({ plugins: [], skipped: [] }),
        remove: () => ({ wasOfficial: false }),
      } as never,
      userAgentOccupied: (id) => id === 'agent-explorer',
    })
    expect(await sync.syncOfficial()).toEqual({ installed: [] })
    expect(await sync.syncOfficial()).toEqual({
      installed: [],
      error: { code: 'agents.catalog.unreachable' },
    })
  })

  it('ignores non-RPC catalog failures without an error code', async () => {
    const sync = createAgentSyncService({
      dir,
      catalog: {
        list: vi.fn(async () => {
          throw new Error('offline')
        }),
      } as never,
      plugins: {
        list: () => ({ plugins: [], skipped: [] }),
        remove: () => ({ wasOfficial: false }),
      } as never,
    })
    expect(await sync.syncOfficial()).toEqual({ installed: [] })
  })

  it('tolerates non-array uninstalledOfficial state', async () => {
    const sync = createAgentSyncService({
      dir,
      catalog: {
        list: vi.fn(async () => ({
          source: 'x',
          plugins: [{ id: 'agent-explorer', source: 'official' as const, name: { 'en-US': 'E' } }],
        })),
        preview: vi.fn(async ({ id }: { id: string }) => ({
          sha256: `hash-${id}`,
          replaces: false,
          plugin: { id, name: id, displayName: { 'en-US': id }, origin: 'official' as const },
        })),
        install: vi.fn(async () => ({
          installed: true,
          replaces: false,
          plugin: {
            id: 'agent-explorer',
            name: 'x',
            displayName: { 'en-US': 'x' },
            origin: 'official',
          },
        })),
      } as never,
      plugins: {
        list: () => ({ plugins: [], skipped: [] }),
        remove: () => ({ wasOfficial: false }),
      } as never,
    })
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, AGENT_PLUGIN_STATE_FILE),
      JSON.stringify({ version: 1, uninstalledOfficial: 'bad' }),
    )
    expect(await sync.syncOfficial()).toEqual({ installed: ['agent-explorer'] })
  })

  it('tolerates missing or corrupt state file', () => {
    const sync = createAgentSyncService({
      dir: path.join(dir, 'nested'),
      catalog: {
        list: async () => ({ source: 'x', plugins: [] }),
        preview: async () => ({}) as never,
        install: async () => ({}) as never,
      } as never,
      plugins: {
        list: () => ({ plugins: [], skipped: [] }),
        remove: () => ({ wasOfficial: false }),
      } as never,
    })
    sync.markUninstalled('agent-explorer')
    sync.markUninstalled('agent-explorer')
    sync.clearUninstalled('never-marked')
    fs.writeFileSync(path.join(dir, 'nested', AGENT_PLUGIN_STATE_FILE), '{')
    sync.clearUninstalled('missing')
    expect(fs.existsSync(path.join(dir, 'nested', AGENT_PLUGIN_STATE_FILE))).toBe(true)
  })
})
