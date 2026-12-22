import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { openSqliteStorage, readSchemaVersion } from '@cairn/storage'
import { describe, expect, it } from 'vitest'
import { generateSynthDatabase } from '../../../e2e/fixtures/synth-db.js'
import { createSessionEventService } from './event-service.js'
import { createSessionManager } from './session-manager.js'

const NOW = 1_700_000_000_000

describe('0.1.x large database upgrade', () => {
  it(
    'upgrades schema 35 to latest, keeps all sessions/events and writes a backup',
    { timeout: 180_000 },
    () => {
      const dir = mkdtempSync(path.join(tmpdir(), 'cairn-upgrade-smoke-'))
      const file = path.join(dir, 'cairn.db')
      try {
        const generated = generateSynthDatabase(file, 'large', {
          projectRoot: path.join(dir, 'projects'),
        })
        const first = generated.sessions[0]!

        // v0.1.18 的 schema 是 35；之后依次新增 0036～0049。
        const legacy = new Database(file)
        legacy.exec('DROP TABLE session_view_snapshots')
        legacy.prepare('DELETE FROM schema_migrations WHERE version = 36').run()
        legacy.prepare('UPDATE schema_meta SET version = 35, updated_at = 7 WHERE id = 1').run()
        legacy.close()

        const before = new Database(file, { readonly: true })
        expect(readSchemaVersion(before)).toBe(35)
        before.close()

        const storage = openSqliteStorage({ file, now: () => NOW })
        try {
          expect(storage.migration).toMatchObject({
            from: 35,
            to: 51,
            backupFile: `${file}.v35-${NOW}.bak`,
          })
          expect(storage.migration?.applied).toEqual(
            expect.arrayContaining([
              '0036_session-view-snapshots',
              '0037_memory-proposals',
              '0039_session-list-heads',
              '0040_memory-vectors',
              '0041_session-messages',
              '0042_session-auto-handle-inbox',
              '0043_session-message-system-sender',
              '0044_project-trust',
              '0045_session-workspace-reclaimed',
              '0046_project-folders',
              '0047_project-hook-trust',
              '0048_project-worktree-script-trust',
              '0049_session-fork-lineage',
              '0050_plugin-bundles',
              '0051_notification-channels',
            ]),
          )
          expect(storage.events.count()).toBe(generated.eventCount)
          expect(storage.sessions.list()).toHaveLength(500)
          expect(storage.sessions.get(first.sessionId)?.title).toBe(first.title)

          const events = createSessionEventService({ storage })
          const manager = createSessionManager({
            storage,
            events,
            supervisor: {
              startHost: async () => {
                throw new Error('升级冒烟不应启动宿主')
              },
            },
            runDefaults: {
              agent: { id: 'default', version: 1 },
              model: { providerId: 'deepseek', modelId: 'deepseek-v4.1-flash' },
              mode: 'interactive',
              limits: {},
            },
          })
          const listed = manager.list({}).sessions
          expect(listed).toHaveLength(500)
          expect(listed.find((session) => session.sessionId === first.sessionId)?.title).toBe(
            first.title,
          )
        } finally {
          storage.close()
        }

        const after = new Database(file, { readonly: true })
        expect(
          after
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_view_snapshots'",
            )
            .get(),
        ).toBeDefined()
        expect(after.prepare('SELECT COUNT(*) AS count FROM sessions').get()).toEqual({
          count: 500,
        })
        expect(after.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({
          count: generated.eventCount,
        })
        after.close()

        const backup = new Database(`${file}.v35-${NOW}.bak`, { readonly: true })
        expect(readSchemaVersion(backup)).toBe(35)
        expect(
          backup
            .prepare(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'session_view_snapshots'",
            )
            .get(),
        ).toBeUndefined()
        expect(backup.prepare('SELECT COUNT(*) AS count FROM sessions').get()).toEqual({
          count: 500,
        })
        expect(backup.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({
          count: generated.eventCount,
        })
        backup.close()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
  )
})
