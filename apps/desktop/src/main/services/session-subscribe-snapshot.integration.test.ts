import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { decodeSessionViewSnapshot } from '@cairn/core'
import { generateSynthDatabase } from '../../../e2e/fixtures/synth-db.js'
import { openSqliteStorage } from '@cairn/storage'
import { buildSessionSubscriptionPayload } from './renderer-gateway-snapshot.js'

const dir = mkdtempSync(path.join(tmpdir(), 'cairn-subscribe-snapshot-'))

afterAll(() => rmSync(dir, { recursive: true, force: true }))

describe('long-session fixture subscribe', () => {
  it('returns snapshot and no backfill events', { timeout: 120_000 }, () => {
    const userData = path.join(dir, 'userdata')
    const db = path.join(userData, 'data', 'cairn.db')
    const generated = generateSynthDatabase(db, 'long-session', {
      projectRoot: path.join(userData, 'synth-projects'),
      createWorkspaceDirs: true,
    })
    const sessionId = generated.sessions[0]!.sessionId
    const storage = openSqliteStorage({ file: db })
    try {
      const payload = buildSessionSubscriptionPayload(
        storage.sessionViewSnapshots,
        { readAfter: (id, after) => storage.events.readAfter(id, after) },
        sessionId,
        0,
      )
      expect(payload.snapshot).toBeDefined()
      expect(payload.events.length).toBe(0)
      expect(payload.snapshot?.seq).toBe(payload.lastSeq)
      expect(payload.snapshot).toBeDefined()
      expect('payload' in payload.snapshot! && typeof payload.snapshot.payload === 'string').toBe(
        true,
      )
      const record = storage.sessionViewSnapshots.get(sessionId)!
      const decodeStarted = performance.now()
      expect(
        decodeSessionViewSnapshot({
          sessionId,
          seq: record.seq,
          version: record.version,
          payload: record.payload,
        }),
      ).toBeDefined()
      const snap = payload.snapshot!
      expect('payload' in snap && typeof snap.payload === 'string').toBe(true)
      const ipcPayload = 'payload' in snap ? snap.payload! : ''
      console.log(
        `snapshot ipc: ${(ipcPayload.length / 1024 / 1024).toFixed(2)} MiB` +
          ('payloadEncoding' in snap && snap.payloadEncoding ? ` (${snap.payloadEncoding})` : '') +
          `, decode ${(performance.now() - decodeStarted).toFixed(1)} ms`,
      )
    } finally {
      storage.close()
    }
  })
})
