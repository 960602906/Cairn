import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER, officialAgentTemplates } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { TEAM_PLUGIN_MAX_BYTES, TEAM_REVIEW_LOOP_PLUGIN_TEXT } from '@cairn/core'
import { createTeamPluginService } from './team-plugin-service.js'

let root: string
let dir: string
let downloads: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-team-plugins-'))
  dir = path.join(root, 'team-plugins')
  downloads = path.join(root, 'downloads')
  fs.mkdirSync(downloads)
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const write = (folder: string, name: string, content: unknown) => {
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, name)
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  return file
}

const agents = () => {
  const published = new Map([
    [BUILTIN_CODER.id, BUILTIN_CODER],
    ...officialAgentTemplates().map(({ id, fields }) => [
      id,
      {
        id,
        version: 1,
        source: 'official' as const,
        status: 'published' as const,
        ...fields,
        createdAt: 0,
        updatedAt: 0,
        schemaVersion: 1 as const,
      },
    ]),
  ] as [string, typeof BUILTIN_CODER | object][])
  return {
    agentExists: vi.fn((id: string) => published.has(id)),
    importPublishedFromPlugin: vi.fn(() => 'imported' as const),
    get: vi.fn(({ agentId }: { agentId: string }) => {
      const pub = published.get(agentId)
      if (!pub) throw new RpcError('agent.not_found', { agentId })
      return {
        agentId,
        source: 'builtin' as const,
        archived: false,
        published: pub,
        validation: { ok: true, errors: [], warnings: [] },
      }
    }),
  } as never
}

describe('team plugin service (ADR-0055)', () => {
  it('lists nothing when the folder does not exist', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(service.list()).toEqual({ plugins: [], skipped: [] })
  })

  it('installs official team-review-loop sample', () => {
    const source = write(downloads, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    const preview = service.install({ path: source })
    expect(preview).toMatchObject({
      installed: false,
      plugin: { id: 'team-review-loop', displayName: { 'en-US': 'Code review pair' } },
    })
    const done = service.install({ path: source, confirm: true })
    expect(done).toMatchObject({ installed: true })
    expect(service.get('team-review-loop')?.id).toBe('team-review-loop')
    expect(service.list().plugins.map((item) => item.id)).toEqual(['team-review-loop'])
  })

  it('skips invalid files and rejects remove for unknown ids', () => {
    fs.mkdirSync(dir, { recursive: true })
    write(dir, 'broken.json', '{')
    write(dir, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    write(dir, 'team-review-loop-copy.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(service.list().skipped.some((item) => item.file === 'broken.json')).toBe(true)
    expect(service.list().skipped.some((item) => item.code === 'teams.plugin.duplicate')).toBe(true)
    expect(() => service.remove({ id: 'not-valid!' })).toThrowError(
      expect.objectContaining({ code: 'teams.plugin.not_found' }),
    )
  })

  it('returns a picked file path', async () => {
    const pickFile = vi.fn(async () => path.join(downloads, 'team-review-loop.json'))
    const service = createTeamPluginService({ dir, agents: agents(), pickFile })
    await expect(service.pick()).resolves.toEqual({
      path: path.join(downloads, 'team-review-loop.json'),
    })
  })

  it('skips unreadable plugin files', () => {
    fs.mkdirSync(dir, { recursive: true })
    const file = write(dir, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const readFileSync = fs.readFileSync.bind(fs)
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      if (args[0] === file) {
        throw Object.assign(new Error('EACCES: permission denied, read'), { code: 'EACCES' })
      }
      return readFileSync(...args)
    })
    try {
      const service = createTeamPluginService({ dir, agents: agents() })
      const listed = service.list()
      expect(listed.plugins).toEqual([])
      expect(listed.skipped).toEqual([
        { file: 'team-review-loop.json', code: 'teams.plugin.invalid' },
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it('skips files that cannot be stat-ed', () => {
    fs.mkdirSync(dir, { recursive: true })
    write(dir, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const target = path.join(dir, 'team-review-loop.json')
    const lstatSync = fs.lstatSync.bind(fs)
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation((...args) => {
      if (args[0] === target) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return lstatSync(...args)
    })
    try {
      const service = createTeamPluginService({ dir, agents: agents() })
      expect(service.list().skipped).toEqual([
        { file: 'team-review-loop.json', code: 'teams.plugin.invalid' },
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it('skips corrupt JSON plugin files with an invalid code', () => {
    fs.mkdirSync(dir, { recursive: true })
    write(dir, 'broken.json', '{')
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(service.list().skipped).toEqual([{ file: 'broken.json', code: 'teams.plugin.invalid' }])
  })

  it('skips symlinks and oversize plugin files', () => {
    fs.mkdirSync(dir, { recursive: true })
    const source = write(downloads, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    fs.symlinkSync(source, path.join(dir, 'team-review-loop.json'))
    write(dir, 'huge.json', 'x'.repeat(TEAM_PLUGIN_MAX_BYTES + 1))
    const service = createTeamPluginService({ dir, agents: agents() })
    const listed = service.list()
    expect(listed.plugins).toEqual([])
    expect(listed.skipped.some((item) => item.file === 'huge.json')).toBe(true)
    expect(listed.skipped.some((item) => item.file === 'team-review-loop.json')).toBe(true)
  })

  it('returns empty pick when no file is chosen', async () => {
    const service = createTeamPluginService({
      dir,
      agents: agents(),
      pickFile: async () => undefined,
    })
    await expect(service.pick()).resolves.toEqual({})
  })

  it('rejects catalog preview when plugin id does not match', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(() =>
      service.previewText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { expectId: 'other-team' }),
    ).toThrowError(expect.objectContaining({ code: 'teams.catalog.invalid' }))
  })

  it('validates and previews team plugins without bundled agents', () => {
    const manifest = JSON.parse(TEAM_REVIEW_LOOP_PLUGIN_TEXT) as Record<string, unknown>
    delete manifest.agents
    const text = JSON.stringify(manifest)
    const service = createTeamPluginService({ dir, agents: agents() })
    const preview = service.previewText(text, {})
    expect(preview.agents).toEqual({ toImport: [], existing: [] })
    expect(() => service.installText(text, {})).not.toThrow()
  })

  it('previews agents that still need importing', () => {
    const bundled = {
      agentExists: (id: string) => id === 'builtin.coder',
      get: vi.fn(({ agentId }: { agentId: string }) => {
        throw new RpcError('agent.not_found', { agentId })
      }),
      importPublishedFromPlugin: vi.fn(() => 'imported' as const),
    } as never
    const service = createTeamPluginService({ dir, agents: bundled })
    const preview = service.previewText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, {})
    expect(preview.agents.toImport.map((agent) => agent.id)).toEqual([
      'agent-explorer',
      'agent-reviewer',
      'agent-tester',
    ])
  })

  it('imports bundled agents with replace false by default', () => {
    const importPublishedFromPlugin = vi.fn(() => 'imported' as const)
    const base = agents() as {
      agentExists: ReturnType<typeof vi.fn>
      get: ReturnType<typeof vi.fn>
    }
    const bundled = { ...base, importPublishedFromPlugin } as never
    const service = createTeamPluginService({ dir, agents: bundled })
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    expect(importPublishedFromPlugin).toHaveBeenCalledWith(
      expect.objectContaining({ replace: false }),
    )
  })

  it('previews and installs catalog text with bundled agents', () => {
    const importPublishedFromPlugin = vi.fn(() => 'imported' as const)
    const base = agents() as {
      agentExists: ReturnType<typeof vi.fn>
      get: ReturnType<typeof vi.fn>
    }
    const bundled = { ...base, importPublishedFromPlugin } as never
    const service = createTeamPluginService({ dir, agents: bundled })
    const preview = service.previewText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    expect(preview.agents.existing).toEqual(['agent-explorer', 'agent-reviewer', 'agent-tester'])
    const done = service.installText(
      TEAM_REVIEW_LOOP_PLUGIN_TEXT,
      { origin: 'official' },
      { replaceAgents: true },
    )
    expect(done.installed).toBe(true)
    expect(importPublishedFromPlugin).toHaveBeenCalled()
    expect(service.originOf('team-review-loop')).toBe('official')
  })

  it('reports missing install paths', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(() =>
      service.install({ path: path.join(dir, 'missing.json'), confirm: true }),
    ).toThrowError(expect.objectContaining({ code: 'teams.plugin.not_found' }))
  })

  it('reads empty plugin provenance records', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.provenance.json'), JSON.stringify({ version: 1 }))
    const service = createTeamPluginService({ dir, agents: agents() })
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    expect(service.list().plugins[0]?.origin).toBe('official')
  })

  it('keeps catalog provenance only for unchanged official installs', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    expect(service.list().plugins[0]?.origin).toBe('official')
    const file = path.join(dir, 'team-review-loop.json')
    const original = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, original.replace('Code review pair', 'Code review pair (edited)'))
    expect(service.list().plugins[0]?.origin).toBe('local')
    fs.writeFileSync(file, original)
    expect(service.list().plugins[0]?.origin).toBe('official')

    const spoof = write(downloads, 'spoof.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    service.install({ path: spoof, confirm: true })
    expect(service.list().plugins[0]?.origin).toBe('local')

    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'third-party' })
    expect(service.list().plugins[0]?.origin).toBe('third-party')
    fs.renameSync(file, path.join(dir, 'renamed.json'))
    expect(service.list().plugins[0]?.origin).toBe('local')
    fs.writeFileSync(path.join(dir, '.provenance.json'), '{broken')
    expect(service.list().plugins[0]?.origin).toBe('local')
  })

  it('forgets provenance when official teams are removed', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    service.remove({ id: 'team-review-loop' })
    expect(
      Object.keys(
        JSON.parse(fs.readFileSync(path.join(dir, '.provenance.json'), 'utf8')).plugins ?? {},
      ),
    ).toEqual([])
    const local = write(downloads, 'from-file.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    service.install({ path: local, confirm: true })
    service.remove({ id: 'team-review-loop' })
    expect(fs.existsSync(path.join(dir, '.provenance.json'))).toBe(true)
  })

  it('exposes installed manifests and clears third-party provenance on remove', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'third-party' })
    expect(service.get('team-review-loop')?.id).toBe('team-review-loop')
    expect(service.remove({ id: 'team-review-loop' }).wasOfficial).toBe(false)
  })

  it('treats a file in place of the plugin folder as no plugins', () => {
    const file = write(root, 'not-a-dir', 'x')
    expect(createTeamPluginService({ dir: file, agents: agents() }).list()).toEqual({
      plugins: [],
      skipped: [],
    })
  })

  it('maps TeamPluginError validation paths into RpcError params', () => {
    const invalid = write(
      downloads,
      'invalid.json',
      JSON.stringify({ schemaVersion: 1, type: 'team', id: 'team-review-loop' }),
    )
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(() => service.install({ path: invalid, confirm: true })).toThrowError(
      expect.objectContaining({
        code: 'teams.plugin.invalid',
      }),
    )
  })

  it('returns bundled-agent preview before confirming a file install', () => {
    const source = write(downloads, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(service.install({ path: source })).toMatchObject({
      installed: false,
      replaces: false,
      agents: expect.objectContaining({ toImport: expect.any(Array) }),
    })
  })

  it('removes duplicate on-disk manifests when confirming install', () => {
    write(dir, 'renamed.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const source = write(downloads, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    service.install({ path: source, confirm: true, replaceAgents: true })
    expect(service.list().plugins).toHaveLength(1)
    expect(fs.existsSync(path.join(dir, 'renamed.json'))).toBe(false)
  })

  it('resolves relative icons when previewing with a catalog base', () => {
    const withIcon = TEAM_REVIEW_LOOP_PLUGIN_TEXT.replace(
      '"schemaVersion": 1',
      '"schemaVersion": 1,\n  "icon": "icons/team.svg"',
    )
    const service = createTeamPluginService({ dir, agents: agents() })
    const preview = service.previewText(withIcon, {
      base: 'https://example.com/catalog/index.json',
    })
    expect(preview.plugin.icon).toBe('https://example.com/catalog/icons/team.svg')
  })

  it('ignores malformed provenance entries when resolving origins', () => {
    const service = createTeamPluginService({ dir, agents: agents() })
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    fs.writeFileSync(
      path.join(dir, '.provenance.json'),
      JSON.stringify({
        version: 1,
        plugins: {
          'team-review-loop': { origin: 'official', sha256: 'mismatch' },
          bogus: null,
        },
      }),
    )
    expect(service.list().plugins[0]?.origin).toBe('local')
  })

  it('rethrows unexpected file system errors', () => {
    expect(() => createTeamPluginService({ dir: `${dir}\0`, agents: agents() }).list()).toThrow()
    expect(() =>
      createTeamPluginService({ dir, agents: agents() }).install({
        path: `${downloads}\0x.json`,
      }),
    ).toThrow(TypeError)
  })

  it('skips unsupported plugin types on disk', () => {
    write(dir, 'theme.json', { schemaVersion: 1, type: 'theme', id: 'night' })
    write(dir, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    expect(service.list()).toMatchObject({
      plugins: [{ id: 'team-review-loop' }],
      skipped: [{ file: 'theme.json', code: 'teams.plugin.unsupported_type' }],
    })
  })

  it('removes an installed plugin', () => {
    const source = write(downloads, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    service.install({ path: source, confirm: true })
    expect(service.remove({ id: 'team-review-loop' })).toEqual({ wasOfficial: false })
    expect(service.list().plugins).toEqual([])
    service.installText(TEAM_REVIEW_LOOP_PLUGIN_TEXT, { origin: 'official' })
    expect(service.remove({ id: 'team-review-loop' }).wasOfficial).toBe(true)
  })
})
