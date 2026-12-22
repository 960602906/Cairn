import { memoryContentFingerprint } from '@cairn/core'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import { describeStorageContract, userEvent } from '../testing/store-contract.js'
import { migrateDatabase } from './migrate.js'
import { MIGRATIONS } from './migrations/index.js'
import { openSqliteStorage } from './storage.js'

const dirs: string[] = []
function tempFile(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cairn-sqlite-'))
  dirs.push(dir)
  return path.join(dir, 'cairn.db')
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describeStorageContract('sqlite', (now) => openSqliteStorage({ file: tempFile(), now }))

describe('openSqliteStorage', () => {
  let file: string

  beforeEach(() => {
    file = tempFile()
  })

  it('migrates a new database to the latest version and enables WAL', () => {
    const storage = openSqliteStorage({ file, now: () => 5 })
    expect(storage.migration).toEqual({
      from: 0,
      to: MIGRATIONS.length,
      applied: [
        '0001_init',
        '0002_providers',
        '0003_provider_compat',
        '0004_file_changes',
        '0005_permission_rules',
        '0006_project_settings',
        '0007_skill_prefs',
        '0008_project_skills_default',
        '0009_mcp',
        '0010_agents',
        '0011_run-snapshots',
        '0012_change-sets',
        '0013_change-set-baseline-time',
        '0014_session-kind',
        '0015_background-commands',
        '0016_project-pinning',
        '0017_session-thinking-level',
        '0018_memory-entries',
        '0019_agent-teams',
        '0020_trial-team',
        '0021_provider-catalog',
        '0022_auto-fix',
        '0023_auto-fix-session-index',
        '0024_auto-fix-last-comment',
        '0025_session-pinning',
        '0026_session-search',
        '0027_auto-fix-git-base',
        '0028_scheduled-tasks',
        '0029_events-session-type-index',
        '0030_memory-completion',
        '0031_memory-search',
        '0032_auto-fix-user-state',
        '0033_auto-fix-post-merge',
        '0034_remove-auto-fix',
        '0035_scheduled-sessions-normal',
        '0036_session-view-snapshots',
        '0037_memory-proposals',
        '0038_scheduled-task-worktree',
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
      ],
    })
    storage.close()

    const db = new Database(file, { readonly: true })
    expect(db.pragma('journal_mode', { simple: true })).toBe('wal')
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => (r as { name: string }).name)
    expect(tables).toEqual([
      'agent_runs',
      'agent_team_versions',
      'agent_teams',
      'agent_versions',
      'agents',
      'background_commands',
      'change_set_files',
      'change_sets',
      'events',
      'file_changes',
      'hunks',
      'mcp_servers',
      'mcp_tool_prefs',
      'memory_entries',
      'memory_rejection_tombstones',
      'memory_search_fts',
      'memory_search_fts_config',
      'memory_search_fts_data',
      'memory_search_fts_docsize',
      'memory_search_fts_idx',
      'memory_vectors',
      'notification_channels',
      'permission_rules',
      'plugin_bundles',
      'project_folders',
      'project_hook_trust',
      'project_plugin_overrides',
      'project_worktree_script_trust',
      'projects',
      'provider_configs',
      'run_snapshots',
      'scheduled_task_runs',
      'scheduled_tasks',
      'schema_meta',
      'schema_migrations',
      'session_list_heads',
      'session_messages',
      'session_search_fts',
      'session_search_fts_config',
      'session_search_fts_data',
      'session_search_fts_docsize',
      'session_search_fts_idx',
      'session_search_text',
      'session_view_snapshots',
      'sessions',
      'skill_prefs',
    ])
    db.close()
  })

  it('keeps data across reopening without migrating again', () => {
    const first = openSqliteStorage({ file, now: () => 10 })
    first.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    first.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话',
    })
    first.events.append([
      { ...userEvent('s1', 1), parentRunId: 'run-0', turnId: 't1', stepId: 'st1' },
      userEvent('s1', 2, '你好'),
    ])
    first.scheduledTasks.create({
      taskId: 'st1',
      title: '每日整理',
      projectPath: '/work/demo',
      prompt: '整理提交',
      permissionMode: 'read-only',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: true,
      nextRunAt: 999,
    })
    first.scheduledTasks.runs.create({
      runId: 'sr1',
      taskId: 'st1',
      scheduledFor: 999,
      status: 'running',
    })
    first.close()

    const second = openSqliteStorage({ file })
    expect(second.migration).toEqual({
      from: MIGRATIONS.length,
      to: MIGRATIONS.length,
      applied: [],
    })
    expect(second.sessions.list().map((s) => s.title)).toEqual(['会话'])
    expect(second.events.readAfter('s1', 0)).toEqual([
      { ...userEvent('s1', 1), parentRunId: 'run-0', turnId: 't1', stepId: 'st1' },
      userEvent('s1', 2, '你好'),
    ])
    expect(second.events.maxSeq('s1')).toBe(2)
    expect(second.scheduledTasks.get('st1')).toMatchObject({
      taskId: 'st1',
      title: '每日整理',
      enabled: true,
      nextRunAt: 999,
      spec: { kind: 'cron', expression: '0 9 * * *' },
    })
    expect(second.scheduledTasks.runs.list('st1')).toMatchObject([
      { runId: 'sr1', taskId: 'st1', scheduledFor: 999, status: 'running' },
    ])
    second.close()
  })

  it('skips corrupted event rows on read and reports diagnostics (P2-11)', () => {
    const first = openSqliteStorage({ file, now: () => 1 })
    first.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    first.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话',
    })
    first.events.append([userEvent('s1', 1, '好的'), userEvent('s1', 2, '坏的')])
    first.close()

    // 模拟半写入 / 迁移遗漏：一条 payload 不是 JSON，一条 payload 形状不对
    const db = new Database(file)
    db.prepare("UPDATE events SET payload = '{broken' WHERE session_id = 's1' AND seq = 1").run()
    db.prepare("UPDATE events SET payload = '{}' WHERE session_id = 's1' AND seq = 2").run()
    db.close()

    const problems: string[] = []
    const second = openSqliteStorage({
      file,
      onInvalidEvent: (sessionId, seq, problem) => {
        problems.push(`${sessionId}#${seq}: ${problem}`)
      },
    })
    expect(second.events.readAfter('s1', 0)).toEqual([])
    expect(problems).toHaveLength(2)
    expect(problems[0]).toContain('s1#1: payload is not JSON')
    expect(problems[1]).toContain('s1#2')
    second.close()

    // 没给诊断回调时同样跳过坏行，不抛错
    const third = openSqliteStorage({ file })
    expect(third.events.readAfter('s1', 0)).toEqual([])
    expect(third.events.readTypes('s1', ['message.user'])).toEqual([])
    third.close()
  })

  it('counts all persisted events across sessions', () => {
    const storage = openSqliteStorage({ file, now: () => 1 })
    expect(storage.events.count()).toBe(0)
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    for (const sessionId of ['s1', 's2']) {
      storage.sessions.create({
        sessionId,
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: sessionId,
      })
    }
    storage.events.append([userEvent('s1', 1), userEvent('s1', 2), userEvent('s2', 1)])
    expect(storage.events.count()).toBe(3)
    storage.close()
  })

  it('backfills the message search index for databases written before it existed', () => {
    const first = openSqliteStorage({ file, now: () => 1 })
    first.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    first.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话',
    })
    first.events.append([userEvent('s1', 1, '修复登录问题')])
    expect(first.sessions.searchText('修复登录')).toEqual([
      { sessionId: 's1', snippet: '修复登录问题' },
    ])
    first.close()

    // 模拟升级前的数据库：没有搜索正文，重新打开时由 TypeScript 回填。
    const db = new Database(file)
    db.exec('DELETE FROM session_search_text')
    db.close()

    const second = openSqliteStorage({ file })
    expect(second.sessions.searchText('修复登录')).toEqual([
      { sessionId: 's1', snippet: '修复登录问题' },
    ])
    second.close()
  })

  it('skips unparseable payloads while backfilling the search index', () => {
    const first = openSqliteStorage({ file, now: () => 1 })
    first.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    first.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话',
    })
    first.events.append([
      userEvent('s1', 1, '可以回填'),
      userEvent('s1', 2, '坏行'),
      userEvent('s1', 3, '第二段'),
      userEvent('s1', 4, '第三段'),
    ])
    first.close()

    // 模拟升级前的数据库：没有搜索正文，其中一条 payload 不是 JSON，一条不是数组，一条没有文字。
    const db = new Database(file)
    db.exec('DELETE FROM session_search_text')
    db.prepare("UPDATE events SET payload = '{broken' WHERE session_id = 's1' AND seq = 2").run()
    db.prepare("UPDATE events SET payload = '{}' WHERE session_id = 's1' AND seq = 4").run()
    db.prepare(
      `UPDATE events SET payload = '{"content":[{"type":"image","blobRef":"b1","mimeType":"image/png"}]}'
       WHERE session_id = 's1' AND seq = 3`,
    ).run()
    db.close()

    const second = openSqliteStorage({ file })
    expect(second.sessions.searchText('可以回填')).toEqual([
      { sessionId: 's1', snippet: '可以回填' },
    ])
    second.close()
  })

  it('skips backfilling when there is nothing to index', () => {
    const first = openSqliteStorage({ file, now: () => 1 })
    first.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    first.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: '会话',
    })
    first.close()

    // 没有可搜索的事件：打开时不写搜索正文，也不报错。
    const second = openSqliteStorage({ file })
    expect(second.sessions.searchText('任何')).toEqual([])
    second.close()
  })

  it('turns legacy scheduled sessions into normal ones so users can keep chatting', () => {
    migrateDatabase({ file, migrations: MIGRATIONS.slice(0, 34) })
    const db = new Database(file)
    db.prepare(
      `INSERT INTO projects (project_id, name, path, created_at, read_agents_md, enable_project_skills)
       VALUES ('p1', 'Old', '/work/old', 1, 1, 1)`,
    ).run()
    db.prepare(
      `INSERT INTO sessions (session_id, project_id, project_path, workspace_path, title, kind, created_at, updated_at)
       VALUES ('s1', 'p1', '/work/old', '/work/old', '定时任务', 'scheduled', 1, 1)`,
    ).run()
    db.close()

    const storage = openSqliteStorage({ file })
    expect(storage.sessions.get('s1')?.kind).toBe('normal')
    storage.close()
  })

  it('turns project skills on for projects created before they became the default', () => {
    migrateDatabase({ file, migrations: MIGRATIONS.slice(0, 7) })
    const db = new Database(file)
    db.prepare(
      `INSERT INTO projects (project_id, name, path, created_at, read_agents_md, enable_project_skills)
       VALUES ('p1', 'Old', '/work/old', 1, 1, 0)`,
    ).run()
    db.close()

    const storage = openSqliteStorage({ file })
    expect(storage.migration.applied).toEqual([
      '0008_project_skills_default',
      '0009_mcp',
      '0010_agents',
      '0011_run-snapshots',
      '0012_change-sets',
      '0013_change-set-baseline-time',
      '0014_session-kind',
      '0015_background-commands',
      '0016_project-pinning',
      '0017_session-thinking-level',
      '0018_memory-entries',
      '0019_agent-teams',
      '0020_trial-team',
      '0021_provider-catalog',
      '0022_auto-fix',
      '0023_auto-fix-session-index',
      '0024_auto-fix-last-comment',
      '0025_session-pinning',
      '0026_session-search',
      '0027_auto-fix-git-base',
      '0028_scheduled-tasks',
      '0029_events-session-type-index',
      '0030_memory-completion',
      '0031_memory-search',
      '0032_auto-fix-user-state',
      '0033_auto-fix-post-merge',
      '0034_remove-auto-fix',
      '0035_scheduled-sessions-normal',
      '0036_session-view-snapshots',
      '0037_memory-proposals',
      '0038_scheduled-task-worktree',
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
    ])
    expect(storage.projects.get('p1')?.enableProjectSkills).toBe(true)
    expect(storage.projects.get('p1')?.trustState).toBe('unknown')
    storage.close()
  })

  it('uses Date.now by default', () => {
    const storage = openSqliteStorage({ file })
    const before = Date.now()
    const project = storage.projects.create({ projectId: 'p', name: 'P', path: '/p' })
    expect(project.createdAt).toBeGreaterThanOrEqual(before)
    storage.close()
  })

  it('writes a consistent database snapshot with VACUUM INTO (M5-06)', () => {
    const storage = openSqliteStorage({ file })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    const backupFile = path.join(path.dirname(file), 'update-backup.db')
    storage.backup(backupFile)
    storage.close()

    const restored = new Database(backupFile, { readonly: true })
    const row = restored.prepare('SELECT name FROM projects WHERE project_id = ?').get('p1')
    expect(row).toEqual({ name: 'Demo' })
    restored.close()
  })

  it('uses events_by_session_type index for readTypes queries', () => {
    const storage = openSqliteStorage({ file, now: () => 5 })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: 'T',
    })
    storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: 'T2',
    })
    storage.events.append([
      userEvent('s1', 1),
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 10,
        seq: 2,
        type: 'session.crashed',
        payload: { error: { code: 'unknown' } },
      },
      userEvent('s1', 3),
      {
        v: 1,
        sessionId: 's2',
        runId: 'r2',
        ts: 11,
        seq: 1,
        type: 'session.crashed',
        payload: { error: { code: 'unknown' } },
      },
      {
        v: 1,
        sessionId: 's2',
        runId: 'r2',
        ts: 12,
        seq: 2,
        type: 'session.team.changed',
        payload: { team: { teamId: 'team-1' } },
      } as never,
    ])
    expect(storage.events.readTypes('s1', ['session.crashed']).map((e) => e.seq)).toEqual([2])
    expect(storage.events.readTypes('s1', ['message.user'], 1).map((e) => e.seq)).toEqual([1])
    expect(
      storage.events.readTypesForSessions!(['s1', 's2'], ['session.crashed']).map(
        (event) => `${event.sessionId}:${event.seq}`,
      ),
    ).toEqual(['s1:2', 's2:1'])
    expect(
      storage.events.readSessionListHeads!(['s1', 's2'], ['session.crashed']).map(
        (event) => `${event.sessionId}:${event.seq}`,
      ),
    ).toEqual(['s1:2', 's2:1'])
    expect(
      storage.events.readSessionListHeads!(['s2'], ['session.team.changed'])[0]?.team,
    ).toMatchObject({ teamId: 'team-1' })
    storage.close()

    const db = new Database(file, { readonly: true })
    const plan = db
      .prepare(
        'EXPLAIN QUERY PLAN SELECT * FROM events INDEXED BY events_by_session_type WHERE session_id = ? AND type IN (?, ?) ORDER BY seq LIMIT ?',
      )
      .all('s1', 'session.crashed', 'turn.started', -1) as { detail: string }[]
    expect(plan.some((row) => row.detail.includes('events_by_session_type'))).toBe(true)
    db.close()
  })

  it('readSessionListHeads splits large session id lists into multiple sqlite chunks', () => {
    const storage = openSqliteStorage({ file, now: () => 5 })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    const sessionIds: string[] = []
    for (let index = 0; index < 994; index++) {
      const sessionId = `s${index}`
      sessionIds.push(sessionId)
      storage.sessions.create({
        sessionId,
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: sessionId,
      })
    }
    expect(storage.events.readSessionListHeads!(sessionIds, ['session.crashed'])).toEqual([])
    storage.close()
  })

  it('skips malformed payloads in session list head batch reads', () => {
    const storage = openSqliteStorage({ file, now: () => 5 })
    storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work/demo',
      title: 'T',
    })
    storage.events.append([
      {
        v: 1,
        sessionId: 's1',
        runId: 'r1',
        ts: 10,
        seq: 1,
        type: 'session.crashed',
        payload: { error: { code: 'unknown' } },
      },
    ])
    storage.close()

    const db = new Database(file)
    db.prepare("UPDATE events SET payload = '{bad' WHERE session_id = 's1'").run()
    db.close()

    const reopened = openSqliteStorage({ file })
    try {
      expect(() => reopened.events.readSessionListHeads!(['s1'], ['session.crashed'])).not.toThrow()
      expect(reopened.events.readSessionListHeads!(['s1'], ['session.crashed'])).toEqual([])
    } finally {
      reopened.close()
    }
  })

  it('reopens an already-migrated database without failing on proposal columns', () => {
    const storage = openSqliteStorage({ file, now: () => 1 })
    storage.close()
    const reopened = openSqliteStorage({ file, now: () => 2 })
    expect(
      reopened.memories.propose({
        memoryId: 'p1',
        scope: 'global',
        content: 'x',
        proposalKind: 'forget',
        correctsMemoryId: 'missing',
      }).proposalKind,
    ).toBe('forget')
    reopened.close()
  })

  it('persists memory rejection tombstones for propose duplicates', () => {
    const storage = openSqliteStorage({ file, now: () => 42 })
    storage.projects.create({ projectId: 'p1', name: 'A', path: '/work/a' })
    const content = 'tombstone sqlite path'
    const key = {
      scope: 'project' as const,
      projectId: 'p1',
      contentHash: memoryContentFingerprint(content),
    }
    expect(storage.memories.isRejected(key)).toBe(false)
    storage.memories.recordRejection(key, 100)
    expect(storage.memories.isRejected(key)).toBe(true)
    storage.close()
  })

  it('refuses to be used after close', () => {
    const storage = openSqliteStorage({ file })
    storage.close()
    expect(() => storage.projects.list()).toThrow()
  })
})
