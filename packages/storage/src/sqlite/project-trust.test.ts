import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { migrateDatabase } from './migrate.js'
import { MIGRATIONS } from './migrations/index.js'
import { openSqliteStorage } from './storage.js'

const dirs: string[] = []
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-project-trust-'))
  dirs.push(dir)
  return path.join(dir, 'cairn.db')
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('project trust migration（M13-03）', () => {
  it('upgrades legacy projects to unknown, defaults new projects to unknown and persists updates', () => {
    const file = tempFile()
    migrateDatabase({
      file,
      migrations: MIGRATIONS.filter((migration) => migration.version <= 43),
    })
    const legacy = new Database(file)
    legacy
      .prepare(
        `INSERT INTO projects (project_id, name, path, created_at, read_agents_md, enable_project_skills)
         VALUES ('legacy', 'Legacy', '/legacy', 1, 1, 1)`,
      )
      .run()
    legacy.close()

    const storage = openSqliteStorage({ file, now: () => 2 })
    try {
      expect(storage.migration).toMatchObject({
        from: 43,
        to: 51,
        applied: [
          '0044_project-trust',
          '0045_session-workspace-reclaimed',
          '0046_project-folders',
          '0047_project-hook-trust',
          '0048_project-worktree-script-trust',
          '0049_session-fork-lineage',
          '0050_plugin-bundles',
          '0051_notification-channels',
        ],
      })
      expect(storage.projects.get('legacy')?.trustState).toBe('unknown')

      const created = storage.projects.create({ projectId: 'new', name: 'New', path: '/new' })
      expect(created.trustState).toBe('unknown')
      expect(storage.projects.update('legacy', { trustState: 'trusted' }).trustState).toBe(
        'trusted',
      )
      expect(storage.projects.update('legacy', { trustState: 'untrusted' }).trustState).toBe(
        'untrusted',
      )
      expect(storage.projects.update('legacy', { name: 'Renamed' }).trustState).toBe('untrusted')
    } finally {
      storage.close()
    }

    const raw = new Database(file)
    try {
      expect(() =>
        raw.prepare("UPDATE projects SET trust_state = 'bogus' WHERE project_id = 'new'").run(),
      ).toThrow()
    } finally {
      raw.close()
    }
  })

  it('replays the migration safely on a current-schema downgrade fixture', () => {
    const file = tempFile()
    const generated = openSqliteStorage({ file, now: () => 1 })
    generated.projects.create({ projectId: 'p1', name: 'Demo', path: '/demo' })
    generated.close()

    const legacy = new Database(file)
    legacy.prepare('DELETE FROM schema_migrations WHERE version >= 44').run()
    legacy.prepare('UPDATE schema_meta SET version = 43 WHERE id = 1').run()
    legacy.close()

    const storage = openSqliteStorage({ file, now: () => 2 })
    try {
      expect(storage.migration?.applied).toEqual([
        '0044_project-trust',
        '0045_session-workspace-reclaimed',
        '0046_project-folders',
        '0047_project-hook-trust',
        '0048_project-worktree-script-trust',
        '0049_session-fork-lineage',
        '0050_plugin-bundles',
        '0051_notification-channels',
      ])
      expect(storage.projects.get('p1')?.trustState).toBe('unknown')
    } finally {
      storage.close()
    }
  })
})
