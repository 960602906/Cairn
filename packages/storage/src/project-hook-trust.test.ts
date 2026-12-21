import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryStorage } from './memory.js'
import { openSqliteStorage } from './sqlite/storage.js'
import type { Storage } from './types.js'

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

describe('projectHookTrust', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  const factories: Array<{ name: string; create: (now: () => number) => Storage }> = [
    { name: 'memory', create: (now) => createMemoryStorage({ now }) },
    {
      name: 'sqlite',
      create: (now) => {
        const dir = mkdtempSync(join(tmpdir(), 'cairn-hook-trust-'))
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

        expect(storage.projectHookTrust.get('p1', '.cairn/hooks.json')).toBeUndefined()
        expect(storage.projectHookTrust.list('p1')).toEqual([])

        expect(() =>
          storage.projectHookTrust.set({
            projectId: 'missing',
            configRelPath: '.cairn/hooks.json',
            sha256: HASH_A,
            status: 'trusted',
          }),
        ).toThrow(/not_found/)

        const first = storage.projectHookTrust.set({
          projectId: 'p1',
          configRelPath: '.cairn/hooks.json',
          sha256: HASH_A,
          status: 'trusted',
        })
        expect(first).toEqual({
          projectId: 'p1',
          configRelPath: '.cairn/hooks.json',
          sha256: HASH_A,
          status: 'trusted',
          decidedAt: expect.any(Number),
        })
        expect(storage.projectHookTrust.get('p1', '.cairn/hooks.json')).toEqual(first)

        const updated = storage.projectHookTrust.set({
          projectId: 'p1',
          configRelPath: '.cairn/hooks.json',
          sha256: HASH_B,
          status: 'untrusted',
        })
        expect(updated.sha256).toBe(HASH_B)
        expect(updated.status).toBe('untrusted')
        expect(updated.decidedAt).toBeGreaterThan(first.decidedAt)

        storage.projectHookTrust.set({
          projectId: 'p1',
          configRelPath: '.cairn/extra-hooks.json',
          sha256: HASH_A,
          status: 'trusted',
        })
        storage.projectHookTrust.set({
          projectId: 'p2',
          configRelPath: '.cairn/hooks.json',
          sha256: HASH_A,
          status: 'trusted',
        })

        expect(storage.projectHookTrust.list('p1').map((item) => item.configRelPath)).toEqual([
          '.cairn/extra-hooks.json',
          '.cairn/hooks.json',
        ])

        storage.projectHookTrust.revoke('p1', '.cairn/hooks.json')
        expect(storage.projectHookTrust.get('p1', '.cairn/hooks.json')).toBeUndefined()
        expect(storage.projectHookTrust.list('p1')).toHaveLength(1)
        expect(storage.projectHookTrust.list('p2')).toHaveLength(1)
      } finally {
        storage.close()
      }
    })
  }

  it('persists trust records across sqlite reopen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cairn-hook-trust-reopen-'))
    dirs.push(dir)
    const file = join(dir, 'cairn.db')
    const first = openSqliteStorage({ file, now: () => 5_000 })
    first.projects.create({ projectId: 'p1', name: 'P1', path: '/p1' })
    first.projectHookTrust.set({
      projectId: 'p1',
      configRelPath: '.cairn/hooks.json',
      sha256: HASH_A,
      status: 'trusted',
    })
    first.close()

    const second = openSqliteStorage({ file, now: () => 6_000 })
    try {
      expect(second.projectHookTrust.get('p1', '.cairn/hooks.json')).toEqual({
        projectId: 'p1',
        configRelPath: '.cairn/hooks.json',
        sha256: HASH_A,
        status: 'trusted',
        decidedAt: 5_000,
      })
    } finally {
      second.close()
    }
  })
})
