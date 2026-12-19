import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import {
  assertStoredSnapshotValid,
  buildSynthDataset,
  seedSessionViewSnapshots,
  writeSynthDataset,
} from '@cairn/core/testing'
import { openSqliteStorage } from './storage.js'

const dir = mkdtempSync(path.join(tmpdir(), 'cairn-snapshot-seed-'))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('seedSessionViewSnapshots', () => {
  it('writes a decodable snapshot for virtual-scroll', () => {
    const dataset = buildSynthDataset('virtual-scroll', { projectRoot: path.join(dir, 'p') })
    const session = dataset.sessions[0]!
    const storage = openSqliteStorage({ file: path.join(dir, 'seed.db') })
    try {
      writeSynthDataset(storage, dataset)
      seedSessionViewSnapshots(storage.sessionViewSnapshots, dataset)
      expect(assertStoredSnapshotValid(storage.sessionViewSnapshots, session.sessionId)).toBe(true)
      expect(storage.sessionViewSnapshots.get(session.sessionId)?.seq).toBe(
        session.events.at(-1)?.seq,
      )
    } finally {
      storage.close()
    }
  })
})
