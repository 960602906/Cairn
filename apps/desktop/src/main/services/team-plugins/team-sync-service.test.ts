import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import { TEAM_PLUGIN_STATE_FILE, createTeamSyncService } from './team-sync-service.js'

let dir: string
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-team-sync-'))
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('team plugin sync (ADR-0055)', () => {
  it('installs official catalog entries and remembers uninstall', async () => {
    const catalog = {
      list: vi.fn(async () => ({
        source: 'x',
        plugins: [{ id: 'team-review-loop', source: 'official' as const, name: { 'en-US': 'T' } }],
      })),
      preview: vi.fn(async ({ id }: { id: string }) => ({
        sha256: `hash-${id}`,
        replaces: false,
        plugin: { id, name: id, displayName: { 'en-US': id }, origin: 'official' as const },
        agents: { toImport: [], existing: [] },
      })),
      install: vi.fn(async () => ({
        installed: true,
        replaces: false,
        plugin: {
          id: 'team-review-loop',
          name: 'x',
          displayName: { 'en-US': 'x' },
          origin: 'official',
        },
        agents: { toImport: [], existing: [] },
      })),
    }
    const plugins = {
      list: vi.fn(() => ({ plugins: [] as { id: string }[], skipped: [] })),
      remove: vi.fn(),
    }
    const sync = createTeamSyncService({
      dir,
      catalog: catalog as never,
      plugins: plugins as never,
    })

    expect(await sync.syncOfficial()).toEqual({ installed: ['team-review-loop'] })
    plugins.list.mockReturnValue({ plugins: [{ id: 'team-review-loop' }], skipped: [] })
    expect(await sync.syncOfficial()).toEqual({ installed: [] })

    sync.markUninstalled('team-review-loop')
    plugins.list.mockReturnValue({ plugins: [], skipped: [] })
    expect(await sync.syncOfficial()).toEqual({ installed: [] })

    sync.clearUninstalled('team-review-loop')
    expect((await sync.syncOfficial()).installed).toEqual(['team-review-loop'])
  })

  it('skips third-party catalog entries and already installed ids', async () => {
    const catalog = {
      list: vi.fn(async () => ({
        source: 'x',
        plugins: [
          { id: 'team-custom', source: 'third-party' as const, name: { 'en-US': 'T' } },
          { id: 'team-review-loop', source: 'official' as const, name: { 'en-US': 'O' } },
        ],
      })),
      preview: vi.fn(),
      install: vi.fn(),
    }
    const plugins = {
      list: vi.fn(() => ({
        plugins: [{ id: 'team-review-loop' }],
        skipped: [],
      })),
      remove: vi.fn(),
    }
    const sync = createTeamSyncService({
      dir,
      catalog: catalog as never,
      plugins: plugins as never,
    })
    expect(await sync.syncOfficial()).toEqual({ installed: [] })
    expect(catalog.preview).not.toHaveBeenCalled()
  })

  it('ignores non-RPC catalog failures without an error code', async () => {
    const sync = createTeamSyncService({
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

  it('returns catalog errors without throwing', async () => {
    const catalog = {
      list: vi.fn(async () => {
        throw new RpcError('teams.catalog.unreachable')
      }),
      preview: vi.fn(),
      install: vi.fn(),
    }
    const sync = createTeamSyncService({
      dir,
      catalog: catalog as never,
      plugins: {
        list: () => ({ plugins: [], skipped: [] }),
        remove: () => ({ wasOfficial: false }),
      } as never,
    })
    expect(await sync.syncOfficial()).toEqual({
      installed: [],
      error: { code: 'teams.catalog.unreachable' },
    })
  })

  it('tolerates non-array uninstalledOfficial state', async () => {
    const catalog = {
      list: vi.fn(async () => ({
        source: 'x',
        plugins: [{ id: 'team-review-loop', source: 'official' as const, name: { 'en-US': 'T' } }],
      })),
      preview: vi.fn(async ({ id }: { id: string }) => ({
        sha256: `hash-${id}`,
        replaces: false,
        plugin: { id, name: id, displayName: { 'en-US': id }, origin: 'official' as const },
        agents: { toImport: [], existing: [] },
      })),
      install: vi.fn(async () => ({
        installed: true,
        replaces: false,
        plugin: {
          id: 'team-review-loop',
          name: 'x',
          displayName: { 'en-US': 'x' },
          origin: 'official',
        },
        agents: { toImport: [], existing: [] },
      })),
    }
    const sync = createTeamSyncService({
      dir,
      catalog: catalog as never,
      plugins: {
        list: () => ({ plugins: [], skipped: [] }),
        remove: () => ({ wasOfficial: false }),
      } as never,
    })
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(
      path.join(dir, TEAM_PLUGIN_STATE_FILE),
      JSON.stringify({ version: 1, uninstalledOfficial: 'bad' }),
    )
    expect(await sync.syncOfficial()).toEqual({ installed: ['team-review-loop'] })
  })

  it('tolerates missing or corrupt state file', () => {
    const sync = createTeamSyncService({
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
    sync.markUninstalled('team-review-loop')
    sync.markUninstalled('team-review-loop')
    sync.clearUninstalled('never-marked')
    fs.writeFileSync(path.join(dir, 'nested', TEAM_PLUGIN_STATE_FILE), '{')
    sync.clearUninstalled('missing')
    expect(fs.existsSync(path.join(dir, 'nested', TEAM_PLUGIN_STATE_FILE))).toBe(true)
  })
})
