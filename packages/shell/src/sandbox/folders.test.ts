import { describe, expect, it } from 'vitest'
import { buildSeatbeltProfile } from './seatbelt.js'

const policy = (profile: 'read-only' | 'workspace-write', network: 'none' = 'none') => ({
  profile,
  network,
})

describe('sandbox writable roots for secondary folders', () => {
  it('adds mounted folders only in workspace-write mode', () => {
    const options = {
      tempDir: '/tmp/sandbox',
      workspaceDir: '/work/main',
      writableRoots: ['/work/folder'],
    }
    const writable = buildSeatbeltProfile({ ...options, policy: policy('workspace-write') })
    expect(writable).toContain('(subpath "/work/folder")')
    const readOnly = buildSeatbeltProfile({ ...options, policy: policy('read-only') })
    expect(readOnly).not.toContain('(subpath "/work/folder")')
  })
})
