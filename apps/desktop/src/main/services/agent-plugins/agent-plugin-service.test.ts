import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AGENT_EXPLORER_PLUGIN_TEXT, BUILTIN_TOOL_CATALOG } from '@cairn/core'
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