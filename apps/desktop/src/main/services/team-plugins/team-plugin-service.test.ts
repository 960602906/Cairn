import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUILTIN_CODER, officialAgentTemplates } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import { TEAM_REVIEW_LOOP_PLUGIN_TEXT } from '@cairn/core'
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
  ] as [string, (typeof BUILTIN_CODER) | object][])
  return {
    agentExists: vi.fn((id: string) => published.has(id)),
    importPublishedFromPlugin: vi.fn(() => ({ imported: true, agentId: 'x' })),
    get: vi.fn(({ agentId }: { agentId: string }) => {
      const pub = published.get(agentId)
      if (!pub) throw new RpcError('agent.not_found', { agentId })
      return {
        agentId,
        source: 'builtin',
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

  it('removes an installed plugin', () => {
    const source = write(downloads, 'team-review-loop.json', TEAM_REVIEW_LOOP_PLUGIN_TEXT)
    const service = createTeamPluginService({ dir, agents: agents() })
    service.install({ path: source, confirm: true })
    service.remove({ id: 'team-review-loop' })
    expect(service.list().plugins).toEqual([])
  })
})
