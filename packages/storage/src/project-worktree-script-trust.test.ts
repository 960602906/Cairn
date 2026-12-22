import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStorage } from './memory.js'
import { openSqliteStorage } from './sqlite/storage.js'
import type { Storage } from './types.js'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

describe('projectWorktreeScriptTrust (M15-04)', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const factories: Array<{ name: string; create: (now: () => number) => Storage }> = [
    { name: 'memory', create: (now) => createMemoryStorage({ now }) },
    {
      name: 'sqlite',
      create: (now) => {
        const dir = mkdtempSync(join(tmpdir(), 'cairn-worktree-trust-'))
        dirs.push(dir)
        return openSqliteStorage({ file: join(dir, 'cairn.db'), now })
      },
    },
  ]

  for (const factory of factories) {
    it(`gets, upserts, lists, and revokes trust records (${factory.name})`, () => {
      let tick = 1_000
      const storage = factory.create(() => ++tick)
      try {
        storage.projects.create({ projectId: 'p1', name: 'P1', path: '/p1' })
        storage.projects.create({ projectId: 'p2', name: 'P2', path: '/p2' })

        expect(storage.projectWorktreeScriptTrust.get('p1', '.cairn/worktree.json')).toBeUndefined()
        expect(storage.projectWorktreeScriptTrust.list('p1')).toEqual([])

        expect(() =>
          storage.projectWorktreeScriptTrust.set({
            projectId: 'missing',
            configRelPath: '.cairn/worktree.json',
            sha256: HASH_A,
            status: 'trusted',
          }),
        ).toThrow(/not_found/)

        const first = storage.projectWorktreeScriptTrust.set({
          projectId: 'p1',
          configRelPath: '.cairn/worktree.json',
          sha256: HASH_A,
          status: 'trusted',
        })
        expect(first).toEqual({
          projectId: 'p1',
          configRelPath: '.cairn/worktree.json',
          sha256: HASH_A,
          status: 'trusted',
          decidedAt: expect.any(Number),
        })
        expect(storage.projectWorktreeScriptTrust.get('p1', '.cairn/worktree.json')).toEqual(first)

        const updated = storage.projectWorktreeScriptTrust.set({
          projectId: 'p1',
          configRelPath: '.cairn/worktree.json',
          sha256: HASH_B,
          status: 'untrusted',
        })
        expect(updated.sha256).toBe(HASH_B)
        expect(updated.status).toBe('untrusted')

        storage.projectWorktreeScriptTrust.set({
          projectId: 'p2',
          configRelPath: '.cairn/worktree.json',
          sha256: HASH_A,
          status: 'trusted',
        })
        expect(storage.projectWorktreeScriptTrust.list('p1')).toHaveLength(1)

        storage.projectWorktreeScriptTrust.revoke('p1', '.cairn/worktree.json')
        expect(storage.projectWorktreeScriptTrust.get('p1', '.cairn/worktree.json')).toBeUndefined()
        expect(storage.projectWorktreeScriptTrust.list('p2')).toHaveLength(1)
      } finally {
        storage.close()
      }
    })
  }

  it('persists trust records across sqlite reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-worktree-trust-reopen-'))
    dirs.push(dir)
    const file = join(dir, 'cairn.db')
    const first = openSqliteStorage({ file, now: () => 5_000 })
    first.projects.create({ projectId: 'p1', name: 'P1', path: '/p1' })
    first.projectWorktreeScriptTrust.set({
      projectId: 'p1',
      configRelPath: '.cairn/worktree.json',
      sha256: HASH_A,
      status: 'trusted',
    })
    first.close()

    const second = openSqliteStorage({ file, now: () => 6_000 })
    try {
      expect(second.projectWorktreeScriptTrust.get('p1', '.cairn/worktree.json')).toEqual({
        projectId: 'p1',
        configRelPath: '.cairn/worktree.json',
        sha256: HASH_A,
        status: 'trusted',
        decidedAt: 5_000,
      })
    } finally {
      second.close()
    }
  })
})
