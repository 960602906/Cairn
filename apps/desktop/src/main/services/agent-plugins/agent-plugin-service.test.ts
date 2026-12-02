import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_EXPLORER_PLUGIN_TEXT,
  AGENT_PLUGIN_MAX_BYTES,
  BUILTIN_TOOL_CATALOG,
} from '@cairn/core'
import { createAgentPluginService } from './agent-plugin-service.js'

let root: string
let dir: string
let downloads: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-agent-plugins-'))
  dir = path.join(root, 'agent-plugins')
  downloads = path.join(root, 'downloads')
  fs.mkdirSync(downloads)
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

const write = (folder: string, name: string, content: string) => {
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, name)
  fs.writeFileSync(file, content)
  return file
}

describe('agent plugin service (ADR-0056)', () => {
  it('lists nothing when the folder does not exist', () => {
    const service = createAgentPluginService({
      dir,
      validationContext: () => ({
        knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
        mcpServers: [],
        mcpTools: [],
        skillNames: [],
        hasModel: () => true,
      }),
    })
    expect(service.list()).toEqual({ plugins: [], skipped: [] })
  })

  it('installs official agent-explorer sample', () => {
    const source = write(downloads, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const service = createAgentPluginService({
      dir,
      validationContext: () => ({
        knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
        mcpServers: [],
        mcpTools: [],
        skillNames: [],
        hasModel: () => true,
      }),
    })
    const preview = service.install({ path: source })
    expect(preview).toMatchObject({
      installed: false,
      plugin: { id: 'agent-explorer', displayName: { 'en-US': 'Explorer' } },
    })
    const done = service.install({ path: source, confirm: true })
    expect(done).toMatchObject({ installed: true })
    expect(service.get('agent-explorer')?.id).toBe('agent-explorer')
    expect(service.list().plugins.map((item) => item.id)).toEqual(['agent-explorer'])
  })

  it('does not install when a user agent occupies the id', () => {
    const source = write(downloads, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const userOccupied = new Set<string>()
    const service = createAgentPluginService({
      dir,
      userAgentOccupied: (id) => userOccupied.has(id),
      validationContext: () => ({
        knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
        mcpServers: [],
        mcpTools: [],
        skillNames: [],
        hasModel: () => true,
      }),
    })
    const preview = service.install({ path: source })
    expect(preview.replaces).toBe(false)
    userOccupied.add('agent-explorer')
    const blocked = service.install({ path: source })
    expect(blocked).toMatchObject({ installed: false, replaces: true })
    expect(() => service.install({ path: source, confirm: true })).toThrowError(
      expect.objectContaining({ code: 'agents.plugin.user_agent_occupied' }),
    )
  })

  const validationContext = () => ({
    knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
    mcpServers: [],
    mcpTools: [],
    skillNames: [],
    hasModel: () => true,
  })

  it('installs from catalog text and records official provenance', () => {
    const service = createAgentPluginService({ dir, validationContext })
    const preview = service.previewText(AGENT_EXPLORER_PLUGIN_TEXT, {
      base: 'https://example.com/',
      expectId: 'agent-explorer',
      origin: 'official',
    })
    expect(preview.replaces).toBe(false)
    const done = service.installText(AGENT_EXPLORER_PLUGIN_TEXT, {
      base: 'https://example.com/',
      expectId: 'agent-explorer',
      origin: 'official',
    })
    expect(done.installed).toBe(true)
    expect(service.originOf('agent-explorer')).toBe('official')
    expect(service.remove({ id: 'agent-explorer' })).toEqual({ wasOfficial: true })
  })

  it('skips invalid plugin files and rejects catalog id mismatch', () => {
    fs.mkdirSync(dir, { recursive: true })
    write(dir, 'broken.json', '{')
    write(dir, 'agent-explorer-dup.json', AGENT_EXPLORER_PLUGIN_TEXT)
    write(dir, 'other.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const service = createAgentPluginService({ dir, validationContext })
    const listed = service.list()
    expect(listed.plugins).toHaveLength(1)
    expect(listed.skipped.some((item) => item.file === 'broken.json')).toBe(true)
    expect(listed.skipped.some((item) => item.code === 'agents.plugin.duplicate')).toBe(true)
    expect(() =>
      service.previewText(AGENT_EXPLORER_PLUGIN_TEXT, { expectId: 'wrong-id' }),
    ).toThrowError(expect.objectContaining({ code: 'agents.catalog.invalid' }))
  })

  it('allows replacing a user agent when replaceUserAgent is set', () => {
    const service = createAgentPluginService({
      dir,
      validationContext,
      userAgentOccupied: (id) => id === 'agent-explorer',
    })
    expect(
      service.installText(AGENT_EXPLORER_PLUGIN_TEXT, {}, { replaceUserAgent: true }).installed,
    ).toBe(true)
  })

  it('reports missing install paths', () => {
    const service = createAgentPluginService({ dir, validationContext })
    expect(() =>
      service.install({ path: path.join(dir, 'missing.json'), confirm: true }),
    ).toThrowError(expect.objectContaining({ code: 'agents.plugin.not_found' }))
  })

  it('returns an empty pick result when no file is chosen', async () => {
    const service = createAgentPluginService({
      dir,
      validationContext,
      pickFile: async () => undefined,
    })
    await expect(service.pick()).resolves.toEqual({})
  })

  it('rejects remove for unknown plugin ids', () => {
    const service = createAgentPluginService({ dir, validationContext })
    expect(() => service.remove({ id: 'not-a-valid-id!' })).toThrowError(
      expect.objectContaining({ code: 'agents.plugin.not_found' }),
    )
  })

  it('returns a picked file path', async () => {
    const pickFile = async () => path.join(downloads, 'agent-explorer.json')
    const service = createAgentPluginService({ dir, validationContext, pickFile })
    await expect(service.pick()).resolves.toEqual({
      path: path.join(downloads, 'agent-explorer.json'),
    })
  })

  it('skips unreadable plugin files', () => {
    fs.mkdirSync(dir, { recursive: true })
    const file = write(dir, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const readFileSync = fs.readFileSync.bind(fs)
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation((...args) => {
      if (args[0] === file) {
        throw Object.assign(new Error('EACCES: permission denied, read'), { code: 'EACCES' })
      }
      return readFileSync(...args)
    })
    try {
      const service = createAgentPluginService({ dir, validationContext })
      const listed = service.list()
      expect(listed.plugins).toEqual([])
      expect(listed.skipped).toEqual([
        { file: 'agent-explorer.json', code: 'agents.plugin.invalid' },
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it('skips files that cannot be stat-ed', () => {
    fs.mkdirSync(dir, { recursive: true })
    write(dir, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const target = path.join(dir, 'agent-explorer.json')
    const lstatSync = fs.lstatSync.bind(fs)
    const spy = vi.spyOn(fs, 'lstatSync').mockImplementation((...args) => {
      if (args[0] === target) {
        throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      }
      return lstatSync(...args)
    })
    try {
      const service = createAgentPluginService({ dir, validationContext })
      expect(service.list().skipped).toEqual([
        { file: 'agent-explorer.json', code: 'agents.plugin.invalid' },
      ])
    } finally {
      spy.mockRestore()
    }
  })

  it('skips corrupt JSON plugin files with an invalid code', () => {
    fs.mkdirSync(dir, { recursive: true })
    write(dir, 'broken.json', '{')
    const service = createAgentPluginService({ dir, validationContext })
    expect(service.list().skipped).toEqual([{ file: 'broken.json', code: 'agents.plugin.invalid' }])
  })

  it('skips symlinks and oversize plugin files', () => {
    fs.mkdirSync(dir, { recursive: true })
    const source = write(downloads, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    fs.symlinkSync(source, path.join(dir, 'agent-explorer.json'))
    write(dir, 'huge.json', 'x'.repeat(AGENT_PLUGIN_MAX_BYTES + 1))
    const service = createAgentPluginService({ dir, validationContext })
    const listed = service.list()
    expect(listed.plugins).toEqual([])
    expect(listed.skipped.some((item) => item.file === 'huge.json')).toBe(true)
    expect(listed.skipped.some((item) => item.file === 'agent-explorer.json')).toBe(true)
  })

  it('reads empty plugin provenance records', () => {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '.provenance.json'), JSON.stringify({ version: 1 }))
    const service = createAgentPluginService({ dir, validationContext })
    service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'official' })
    expect(service.list().plugins[0]?.origin).toBe('official')
  })

  it('keeps catalog provenance only for unchanged official installs', () => {
    const service = createAgentPluginService({ dir, validationContext })
    service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'official' })
    expect(service.list().plugins[0]?.origin).toBe('official')
    const file = path.join(dir, 'agent-explorer.json')
    const original = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, original.replace('Explorer', 'Explorer (edited)'))
    expect(service.list().plugins[0]?.origin).toBe('local')
    fs.writeFileSync(file, original)
    expect(service.list().plugins[0]?.origin).toBe('official')

    const spoof = write(downloads, 'spoof.json', AGENT_EXPLORER_PLUGIN_TEXT)
    service.install({ path: spoof, confirm: true })
    expect(service.list().plugins[0]?.origin).toBe('local')

    service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'third-party' })
    expect(service.list().plugins[0]?.origin).toBe('third-party')
    fs.renameSync(file, path.join(dir, 'renamed.json'))
    expect(service.list().plugins[0]?.origin).toBe('local')
    fs.writeFileSync(path.join(dir, '.provenance.json'), '{broken')
    expect(service.list().plugins[0]?.origin).toBe('local')
  })

  it('forgets provenance entries when official plugins are removed', () => {
    const service = createAgentPluginService({ dir, validationContext })
    service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'official' })
    service.remove({ id: 'agent-explorer' })
    expect(
      Object.keys(
        JSON.parse(fs.readFileSync(path.join(dir, '.provenance.json'), 'utf8')).plugins ?? {},
      ),
    ).toEqual([])
    const local = write(downloads, 'from-file.json', AGENT_EXPLORER_PLUGIN_TEXT)
    service.install({ path: local, confirm: true })
    service.remove({ id: 'agent-explorer' })
    expect(fs.existsSync(path.join(dir, '.provenance.json'))).toBe(true)
  })

  it('exposes installed manifests and clears third-party provenance on remove', () => {
    const service = createAgentPluginService({ dir, validationContext })
    service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'third-party' })
    expect(service.get('agent-explorer')?.id).toBe('agent-explorer')
    expect(service.remove({ id: 'agent-explorer' }).wasOfficial).toBe(false)
  })

  it('treats a file in place of the plugin folder as no plugins', () => {
    const file = write(root, 'not-a-dir', 'x')
    expect(createAgentPluginService({ dir: file, validationContext }).list()).toEqual({
      plugins: [],
      skipped: [],
    })
  })

  it('uses default validation context when the option is omitted', () => {
    const service = createAgentPluginService({ dir })
    expect(() => service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'official' })).toThrow(
      /Invalid agent template/,
    )
  })

  it('maps AgentPluginError validation paths into RpcError params', () => {
    const invalid = write(
      downloads,
      'invalid.json',
      JSON.stringify({ schemaVersion: 1, type: 'agent', id: 'agent-explorer' }),
    )
    const service = createAgentPluginService({ dir, validationContext })
    expect(() => service.install({ path: invalid, confirm: true })).toThrowError(
      expect.objectContaining({
        code: 'agents.plugin.invalid',
      }),
    )
  })

  it('deduplicates on-disk manifests when confirming install', () => {
    write(dir, 'renamed.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const source = write(downloads, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const service = createAgentPluginService({ dir, validationContext })
    service.install({ path: source, confirm: true })
    expect(service.list().plugins).toHaveLength(1)
    expect(fs.existsSync(path.join(dir, 'renamed.json'))).toBe(false)
  })

  it('resolves relative icons when previewing with a catalog base', () => {
    const withIcon = AGENT_EXPLORER_PLUGIN_TEXT.replace(
      '"schemaVersion": 1',
      '"schemaVersion": 1,\n  "icon": "icons/agent.svg"',
    )
    const service = createAgentPluginService({ dir, validationContext })
    const preview = service.previewText(withIcon, {
      base: 'https://example.com/catalog/index.json',
      origin: 'third-party',
    })
    expect(preview.plugin.icon).toBe('https://example.com/catalog/icons/agent.svg')
  })

  it('returns preview results before confirming a file install', () => {
    const source = write(downloads, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const service = createAgentPluginService({ dir, validationContext })
    expect(service.install({ path: source })).toMatchObject({
      installed: false,
      replaces: false,
      plugin: { id: 'agent-explorer' },
    })
  })

  it('rethrows unexpected file system errors', () => {
    expect(() => createAgentPluginService({ dir: `${dir}\0`, validationContext }).list()).toThrow()
    expect(() =>
      createAgentPluginService({ dir, validationContext }).install({
        path: `${downloads}\0x.json`,
      }),
    ).toThrow(TypeError)
  })

  it('skips unsupported plugin types on disk', () => {
    write(dir, 'theme.json', JSON.stringify({ schemaVersion: 1, type: 'theme', id: 'night' }))
    write(dir, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const service = createAgentPluginService({ dir, validationContext })
    expect(service.list()).toMatchObject({
      plugins: [{ id: 'agent-explorer' }],
      skipped: [{ file: 'theme.json', code: 'agents.plugin.unsupported_type' }],
    })
  })

  it('ignores malformed provenance entries when resolving origins', () => {
    const service = createAgentPluginService({ dir, validationContext })
    service.installText(AGENT_EXPLORER_PLUGIN_TEXT, { origin: 'official' })
    fs.writeFileSync(
      path.join(dir, '.provenance.json'),
      JSON.stringify({
        version: 1,
        plugins: {
          'agent-explorer': { origin: 'official', sha256: 'mismatch' },
          bogus: null,
        },
      }),
    )
    expect(service.list().plugins[0]?.origin).toBe('local')
  })

  it('removes an installed plugin', () => {
    const source = write(downloads, 'agent-explorer.json', AGENT_EXPLORER_PLUGIN_TEXT)
    const service = createAgentPluginService({
      dir,
      validationContext: () => ({
        knownTools: BUILTIN_TOOL_CATALOG.map((tool) => tool.name),
        mcpServers: [],
        mcpTools: [],
        skillNames: [],
        hasModel: () => true,
      }),
    })
    service.install({ path: source, confirm: true })
    service.remove({ id: 'agent-explorer' })
    expect(service.list().plugins).toEqual([])
  })
})
