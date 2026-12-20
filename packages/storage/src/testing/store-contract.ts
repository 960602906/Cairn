/**
 * 存储契约测试。每个实现（内存、SQLite）都用自己的工厂调用一次，保证行为一致：
 *
 * ```ts
 * describeStorageContract('memory', (now) => createMemoryStorage({ now }))
 * ```
 *
 * 工厂每个用例调用一次，必须返回空的存储，并使用传入的时间来源。
 */
import type { PermissionRule, PersistedEvent } from '@cairn/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { StorageError, StorageErrorCode, type ProposeMemoryInput, type Storage } from '../types.js'
import { EventTypes } from '@cairn/protocol'

export type StorageFactory = (now: () => number) => Storage

/** 构造一条可落库的 `message.user` 事件。 */
export function userEvent(sessionId: string, seq: number, text = `m${seq}`): PersistedEvent {
  return {
    v: 1,
    sessionId,
    runId: 'run-1',
    ts: 1_000 + seq,
    seq,
    type: EventTypes.MESSAGE_USER,
    payload: { messageId: `msg-${seq}`, content: [{ type: 'text', text }] },
  }
}

function expectStorageError(fn: () => unknown, code: StorageErrorCode): void {
  let caught: unknown
  try {
    fn()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(StorageError)
  expect((caught as StorageError).code).toBe(code)
}

export function describeStorageContract(name: string, factory: StorageFactory): void {
  describe(`storage contract: ${name}`, () => {
    let clock = 0
    let storage: Storage

    beforeEach(() => {
      clock = 100
      storage = factory(() => clock)
    })

    afterEach(() => {
      storage.close()
    })

    const seed = (): void => {
      storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
      storage.sessions.create({
        sessionId: 's1',
        projectId: 'p1',
        workspacePath: '/work/demo',
        title: '第一个会话',
      })
    }

    describe('background commands', () => {
      it('persists lifecycle and bounded output without exposing mutable records', () => {
        seed()
        const record = {
          commandId: 'cmd1',
          sessionId: 's1',
          runId: 'r1',
          command: 'echo ok',
          cwd: '/work/demo',
          startedAt: 100,
          status: 'running' as const,
        }
        expect(storage.commands.create(record)).toEqual(record)
        expect(storage.commands.get('cmd1')).toEqual(record)
        expect(storage.commands.get('missing')).toBeUndefined()
        expectStorageError(() => storage.commands.create(record), StorageErrorCode.Conflict)
        expect(storage.commands.list()).toEqual([record])
        storage.commands.create({ ...record, commandId: 'cmd0', startedAt: 50 })
        expect(storage.commands.list().map((c) => c.commandId)).toEqual(['cmd1', 'cmd0'])
        const stopped = storage.commands.finish('cmd1', 'stopped', null, 120)
        expect(stopped).toEqual({ ...record, status: 'stopped', exitCode: null, endedAt: 120 })
        const output = {
          command: stopped,
          chunks: [{ stream: 'stdout' as const, text: 'ok' }],
          omittedChars: 0,
        }
        storage.commands.saveOutput('cmd1', output)
        output.chunks[0]!.text = 'changed'
        expect(storage.commands.output('cmd1')?.chunks[0]?.text).toBe('ok')
        expect(storage.commands.output('missing')).toBeUndefined()
        expectStorageError(
          () => storage.commands.finish('missing', 'failed', null, 120),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.commands.saveOutput('missing', output),
          StorageErrorCode.NotFound,
        )
      })

      it('rolls back creation in a failed transaction', () => {
        seed()
        expect(() =>
          storage.transaction(() => {
            storage.commands.create({
              commandId: 'cmd1',
              sessionId: 's1',
              runId: 'r1',
              command: 'echo',
              cwd: '/work/demo',
              startedAt: 100,
              status: 'running',
            })
            throw new Error('rollback')
          }),
        ).toThrow('rollback')
        expect(storage.commands.list()).toEqual([])
        expectStorageError(
          () =>
            storage.commands.create({
              commandId: 'cmd2',
              sessionId: 'missing',
              runId: 'r1',
              command: 'echo',
              cwd: '/work/demo',
              startedAt: 100,
              status: 'running',
            }),
          StorageErrorCode.NotFound,
        )
      })
    })

    describe('projects', () => {
      it('creates and reads projects', () => {
        const created = storage.projects.create({
          projectId: 'p1',
          name: 'Demo',
          path: '/work/demo',
        })
        expect(created).toEqual({
          projectId: 'p1',
          name: 'Demo',
          path: '/work/demo',
          createdAt: 100,
          readAgentsMd: true,
          enableProjectSkills: true,
          trustState: 'unknown',
        })
        expect(storage.projects.get('p1')).toEqual(created)
        expect(storage.projects.getByPath('/work/demo')).toEqual(created)
        expect(storage.projects.get('missing')).toBeUndefined()
        expect(storage.projects.getByPath('/missing')).toBeUndefined()
      })

      it('lists projects newest first', () => {
        storage.projects.create({ projectId: 'a', name: 'A', path: '/a' })
        clock = 200
        storage.projects.create({ projectId: 'b', name: 'B', path: '/b' })
        expect(storage.projects.list().map((p) => p.projectId)).toEqual(['b', 'a'])
      })

      it('breaks ties on creation time by project id', () => {
        storage.projects.create({ projectId: 'b', name: 'B', path: '/b' })
        storage.projects.create({ projectId: 'a', name: 'A', path: '/a' })
        expect(storage.projects.list().map((p) => p.projectId)).toEqual(['a', 'b'])
      })

      it('rejects duplicate ids and paths', () => {
        storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
        expectStorageError(
          () => storage.projects.create({ projectId: 'p1', name: 'X', path: '/other' }),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.projects.create({ projectId: 'p2', name: 'X', path: '/work/demo' }),
          StorageErrorCode.Conflict,
        )
        expect(storage.projects.list()).toHaveLength(1)
      })

      it('updates settings and hides a removed project until it is restored', () => {
        storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
        expect(
          storage.projects.update('p1', { name: 'Renamed', readAgentsMd: false }),
        ).toMatchObject({
          name: 'Renamed',
          readAgentsMd: false,
          enableProjectSkills: true,
        })
        expect(
          storage.projects.update('p1', { enableProjectSkills: false }).enableProjectSkills,
        ).toBe(false)
        clock = 300
        const removed = storage.projects.remove('p1')
        expect(removed.removedAt).toBe(300)
        expect(storage.projects.list()).toEqual([])
        expect(storage.projects.get('p1')?.removedAt).toBe(300)
        expect(storage.projects.getByPath('/work/demo')?.name).toBe('Renamed')
        expectStorageError(
          () => storage.projects.update('p1', { name: 'X' }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.projects.remove('p1'), StorageErrorCode.NotFound)
        expectStorageError(() => storage.projects.remove('missing'), StorageErrorCode.NotFound)
        const restored = storage.projects.restore('p1')
        expect(restored.removedAt).toBeUndefined()
        expect(restored).toMatchObject({
          name: 'Renamed',
          readAgentsMd: false,
          enableProjectSkills: false,
        })
        expect(storage.projects.list().map((p) => p.projectId)).toEqual(['p1'])
        expect(
          storage.projects.update('p1', { readAgentsMd: true, enableProjectSkills: true }),
        ).toMatchObject({ readAgentsMd: true, enableProjectSkills: true })
        expectStorageError(() => storage.projects.restore('missing'), StorageErrorCode.NotFound)
      })

      it('pins and archives a project, then clears both timestamps', () => {
        storage.projects.create({ projectId: 'p1', name: 'Demo', path: '/work/demo' })
        clock = 400
        expect(storage.projects.update('p1', { pinned: true })).toMatchObject({
          pinnedAt: 400,
        })
        clock = 500
        const archived = storage.projects.update('p1', { archived: true })
        expect(archived).toMatchObject({ pinnedAt: 400, archivedAt: 500 })
        const cleared = storage.projects.update('p1', { pinned: false, archived: false })
        expect(cleared.pinnedAt).toBeUndefined()
        expect(cleared.archivedAt).toBeUndefined()
      })
    })

    describe('sessions', () => {
      it('creates a session with the project path', () => {
        seed()
        expect(storage.sessions.get('s1')).toEqual({
          sessionId: 's1',
          projectId: 'p1',
          projectPath: '/work/demo',
          workspacePath: '/work/demo',
          title: '第一个会话',
          archived: false,
          pinned: false,
          autoHandleInbox: false,
          kind: 'normal',
          createdAt: 100,
          updatedAt: 100,
        })
        expect(storage.sessions.get('missing')).toBeUndefined()
      })

      it('records the session model', () => {
        seed()
        const model = { providerId: 'deepseek', modelId: 'deepseek-chat' }
        const created = storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '',
          model,
        })
        expect(created.model).toEqual(model)
        expect(storage.sessions.get('s2')?.model).toEqual(model)
        expect(storage.sessions.rename('s2', 'x').model).toEqual(model)
        expect(storage.sessions.list().find((s) => s.sessionId === 's2')?.model).toEqual(model)
        expect(storage.sessions.get('s1')).not.toHaveProperty('model')
      })

      it('changes the session model (M2-04)', () => {
        seed()
        clock = 500
        const next = { providerId: 'p2', modelId: 'm2' }
        expect(storage.sessions.setModel('s1', next)).toMatchObject({ model: next, updatedAt: 500 })
        expect(storage.sessions.get('s1')?.model).toEqual(next)
      })

      it('stores the thinking level of a session on its own', () => {
        seed()
        expect(storage.sessions.get('s1')).not.toHaveProperty('thinkingLevel')
        clock = 500
        expect(storage.sessions.setThinkingLevel('s1', 'low')).toMatchObject({
          thinkingLevel: 'low',
          updatedAt: 500,
        })
        expect(storage.sessions.get('s1')?.thinkingLevel).toBe('low')
        expect(storage.sessions.setThinkingLevel('s1', 'high').thinkingLevel).toBe('high')
        expectStorageError(
          () => storage.sessions.setThinkingLevel('nope', 'low'),
          StorageErrorCode.NotFound,
        )
      })

      it('toggles auto-handling of cross-session requests without touching updatedAt', () => {
        seed()
        expect(storage.sessions.get('s1')?.autoHandleInbox).toBe(false)
        const before = storage.sessions.get('s1')!.updatedAt
        clock = 500
        expect(storage.sessions.setAutoHandleInbox('s1', true)).toMatchObject({
          autoHandleInbox: true,
          updatedAt: before,
        })
        expect(storage.sessions.get('s1')?.autoHandleInbox).toBe(true)
        expect(storage.sessions.list()[0]?.autoHandleInbox).toBe(true)
        expect(storage.sessions.setAutoHandleInbox('s1', false).autoHandleInbox).toBe(false)
        expectStorageError(
          () => storage.sessions.setAutoHandleInbox('nope', true),
          StorageErrorCode.NotFound,
        )
      })

      it('records workspace reclaim state without touching updatedAt or session flags', () => {
        seed()
        const before = storage.sessions.get('s1')!
        clock = 500
        const marked = storage.sessions.setWorkspaceReclaimed('s1', true)
        expect(marked).toMatchObject({
          workspaceReclaimed: true,
          title: before.title,
          archived: before.archived,
          pinned: before.pinned,
          updatedAt: before.updatedAt,
        })
        expect(storage.sessions.get('s1')?.workspaceReclaimed).toBe(true)
        expect(storage.sessions.list()[0]?.workspaceReclaimed).toBe(true)
        const cleared = storage.sessions.setWorkspaceReclaimed('s1', false)
        expect(cleared).not.toHaveProperty('workspaceReclaimed')
        expect(cleared.updatedAt).toBe(before.updatedAt)
        expectStorageError(
          () => storage.sessions.setWorkspaceReclaimed('nope', true),
          StorageErrorCode.NotFound,
        )
      })

      it('updates the session kind for scheduled-to-normal conversion', () => {
        seed()
        expect(storage.sessions.setKind('s1', 'scheduled')).toMatchObject({ kind: 'scheduled' })
        expect(storage.sessions.get('s1')?.kind).toBe('scheduled')
        expect(storage.sessions.setKind('s1', 'normal').kind).toBe('normal')
        expectStorageError(
          () => storage.sessions.setKind('nope', 'normal'),
          StorageErrorCode.NotFound,
        )
      })

      it('rejects unknown projects and duplicate ids', () => {
        seed()
        expectStorageError(
          () =>
            storage.sessions.create({
              sessionId: 's2',
              projectId: 'nope',
              workspacePath: '/x',
              title: '',
            }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () =>
            storage.sessions.create({
              sessionId: 's1',
              projectId: 'p1',
              workspacePath: '/x',
              title: '',
            }),
          StorageErrorCode.Conflict,
        )
      })

      it('renames, archives and touches, updating updatedAt', () => {
        seed()
        clock = 200
        expect(storage.sessions.rename('s1', '新标题')).toMatchObject({
          title: '新标题',
          updatedAt: 200,
        })
        clock = 300
        expect(storage.sessions.touch('s1')).toMatchObject({ title: '新标题', updatedAt: 300 })
        clock = 400
        expect(storage.sessions.archive('s1')).toMatchObject({ archived: true, updatedAt: 400 })
        expect(storage.sessions.get('s1')).toMatchObject({
          title: '新标题',
          archived: true,
          createdAt: 100,
        })
      })

      it('pins sessions without touching updatedAt and lists pinned first', () => {
        seed()
        clock = 200
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '第二个会话',
        })
        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s2', 's1'])

        clock = 300
        const pinned = storage.sessions.setPinned('s1', true)
        expect(pinned).toMatchObject({ sessionId: 's1', pinned: true, updatedAt: 100 })
        expect(storage.sessions.get('s1')?.pinned).toBe(true)
        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s1', 's2'])

        expect(storage.sessions.setPinned('s1', false).pinned).toBe(false)
        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s2', 's1'])
      })

      it('searches message text across sessions, with snippets and case-insensitive terms', () => {
        seed()
        storage.events.append([
          userEvent('s1', 1, '请帮我修复登录问题'),
          {
            v: 1,
            sessionId: 's1',
            runId: 'run-1',
            ts: 1_001,
            seq: 2,
            type: EventTypes.MESSAGE_ASSISTANT_COMPLETED,
            payload: {
              messageId: 'msg-2',
              content: [{ type: 'text', text: '已经修好登录问题了' }],
              model: { providerId: 'p', modelId: 'm' },
            },
          },
        ])
        clock = 200
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '另一个会话',
        })
        storage.events.append([userEvent('s2', 1, 'Fix Login Bug in the parser')])

        const hits = storage.sessions.searchText('登录')
        expect(hits.map((hit) => hit.sessionId)).toEqual(['s1'])
        expect(hits[0]?.snippet).toContain('登录')
        expect(storage.sessions.searchText('已经 修好').map((hit) => hit.sessionId)).toEqual(['s1'])
        expect(storage.sessions.searchText('LOGIN bug').map((hit) => hit.sessionId)).toEqual(['s2'])
        expect(storage.sessions.searchText('没有这句话')).toEqual([])
        expect(storage.sessions.searchText('   ')).toEqual([])
        expect(storage.sessions.searchText('登录', { limit: 1 })).toHaveLength(1)
      })

      it('stops scanning sessions once the search limit is reached', () => {
        seed()
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '第二个会话',
        })
        storage.events.append([
          userEvent('s1', 1, '请帮我修复登录问题'),
          userEvent('s2', 1, '登录还有问题'),
        ])
        expect(storage.sessions.searchText('登录', { limit: 1 })).toHaveLength(1)
      })

      it('excludes archived sessions from search unless asked, and forgets deleted ones', () => {
        seed()
        storage.events.append([userEvent('s1', 1, '需要记住的关键词')])
        expect(storage.sessions.searchText('关键词').map((hit) => hit.sessionId)).toEqual(['s1'])

        clock = 200
        storage.sessions.archive('s1')
        expect(storage.sessions.searchText('关键词')).toEqual([])
        expect(
          storage.sessions
            .searchText('关键词', { includeArchived: true })
            .map((hit) => hit.sessionId),
        ).toEqual(['s1'])

        storage.sessions.remove('s1')
        expect(storage.sessions.searchText('关键词', { includeArchived: true })).toEqual([])
      })

      it('reports missing sessions on update', () => {
        expectStorageError(() => storage.sessions.rename('nope', 't'), StorageErrorCode.NotFound)
        expectStorageError(
          () => storage.sessions.setPinned('nope', true),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.sessions.archive('nope'), StorageErrorCode.NotFound)
        expectStorageError(() => storage.sessions.unarchive('nope'), StorageErrorCode.NotFound)
        expectStorageError(
          () => storage.sessions.setModel('nope', { providerId: 'p', modelId: 'm' }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.sessions.touch('nope'), StorageErrorCode.NotFound)
      })

      it('lists by updatedAt, filtering archived sessions and by project', () => {
        seed()
        storage.projects.create({ projectId: 'p2', name: 'Other', path: '/work/other' })
        clock = 200
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '',
        })
        clock = 300
        storage.sessions.create({
          sessionId: 's3',
          projectId: 'p2',
          workspacePath: '/work/other',
          title: '',
        })
        clock = 400
        storage.sessions.touch('s1')
        storage.sessions.archive('s2')

        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s1', 's3'])
        expect(storage.sessions.list({ includeArchived: true }).map((s) => s.sessionId)).toEqual([
          's1',
          's2',
          's3',
        ])
        expect(
          storage.sessions.list({ projectId: 'p1', includeArchived: true }).map((s) => s.sessionId),
        ).toEqual(['s1', 's2'])
      })

      it('restores an archived session with unarchive', () => {
        seed()
        storage.sessions.archive('s1')
        expect(storage.sessions.list()).toEqual([])

        clock = 500
        const restored = storage.sessions.unarchive('s1')
        expect(restored).toMatchObject({ sessionId: 's1', archived: false, updatedAt: 500 })
        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s1'])
      })

      it('marks trial sessions and excludes them from the default list', () => {
        seed()
        clock = 200
        const trial = storage.sessions.create({
          sessionId: 't1',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '试运行',
          kind: 'trial',
          trialAgentId: 'user.reviewer',
          trialDraftHash: 'draft-1',
        })
        expect(trial).toMatchObject({
          sessionId: 't1',
          kind: 'trial',
          trialAgentId: 'user.reviewer',
          trialDraftHash: 'draft-1',
        })
        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s1'])
        expect(storage.sessions.list({ includeTrial: true }).map((s) => s.sessionId)).toEqual([
          't1',
          's1',
        ])
        expect(storage.sessions.get('t1')).toEqual(trial)
      })

      it('excludes historical auto-fix sessions from the default list unless includeAutoFix is set', () => {
        seed()
        clock = 300
        const autoFix = storage.sessions.create({
          sessionId: 'af1',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '自动修复 o/r#1',
          kind: 'auto-fix',
        })
        expect(storage.sessions.list().map((s) => s.sessionId)).toEqual(['s1'])
        expect(storage.sessions.list({ includeAutoFix: true }).map((s) => s.sessionId)).toEqual([
          'af1',
          's1',
        ])
        expect(storage.sessions.get('af1')).toEqual(autoFix)
        storage.events.append([
          {
            v: 1,
            sessionId: 'af1',
            runId: 'af1',
            seq: 1,
            ts: 310,
            type: EventTypes.MESSAGE_USER,
            payload: { messageId: 'm-af', content: [{ type: 'text', text: 'autofix secret' }] },
          },
        ])
        expect(storage.sessions.searchText('autofix')).toEqual([])
      })

      it('records the team template behind a team trial (M7-09)', () => {
        seed()
        clock = 300
        const trial = storage.sessions.create({
          sessionId: 't2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '团队试运行',
          kind: 'trial',
          trialAgentId: 'builtin.coder',
          trialDraftHash: 'agent-draft',
          trialTeamId: 'team.review',
          trialTeamDraftHash: 'team-draft',
        })
        expect(trial).toMatchObject({
          kind: 'trial',
          trialAgentId: 'builtin.coder',
          trialTeamId: 'team.review',
          trialTeamDraftHash: 'team-draft',
        })
        expect(storage.sessions.get('t2')).toEqual(trial)
        expect(storage.sessions.list({ includeTrial: true }).map((s) => s.sessionId)).toEqual([
          't2',
          's1',
        ])
      })

      it('removes a session with its events and reports missing sessions', () => {
        seed()
        storage.events.append([userEvent('s1', 1)])
        storage.changes.create({
          changeId: 'change-1',
          sessionId: 's1',
          path: 'a.ts',
          kind: 'modify',
          added: 2,
          removed: 1,
          hunks: [
            { oldStart: 1, oldLines: 1, newStart: 1, newLines: 2 },
            { oldStart: 10, oldLines: 2, newStart: 12, newLines: 1 },
          ],
        })
        // 撤销记录的自引用链（revert_of）也随会话删除
        storage.changes.create({
          changeId: 'change-1-revert',
          sessionId: 's1',
          path: 'a.ts',
          kind: 'modify',
          added: 1,
          removed: 2,
          revertOf: 'change-1',
          hunks: [{ oldStart: 1, oldLines: 2, newStart: 1, newLines: 1 }],
        })
        storage.permissionRules.add({
          rule: {
            id: 'rule-1',
            scope: 'session',
            effect: 'allow',
            match: { tool: 'read_file' },
            source: 'user',
          },
          sessionId: 's1',
        })
        storage.runSnapshots.add({
          snapshotId: 'snapshot-1',
          sessionId: 's1',
          runId: 'r1',
          tokens: 1,
          data: {},
        })
        storage.changeSets.create({
          changeSetId: 'change-set-1',
          sessionId: 's1',
          runId: 'r1',
          baseCommit: 'base',
          gitDir: '/repo/.git',
          workspacePath: '/work/isolated',
        })
        storage.changeSets.addFile({
          changeSetId: 'change-set-1',
          path: 'a.ts',
          kind: 'modified',
          added: 1,
          removed: 0,
          binary: false,
          large: false,
        })
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '保留',
        })
        storage.changes.create({
          changeId: 'change-2',
          sessionId: 's2',
          path: 'b.ts',
          kind: 'modify',
          added: 1,
          removed: 0,
          hunks: [],
        })
        storage.permissionRules.add({
          rule: {
            id: 'rule-2',
            scope: 'session',
            effect: 'allow',
            match: { tool: 'read_file' },
            source: 'user',
          },
          sessionId: 's2',
        })
        storage.runSnapshots.add({
          snapshotId: 'snapshot-2',
          sessionId: 's2',
          runId: 'r2',
          tokens: 1,
          data: {},
        })
        storage.changeSets.create({
          changeSetId: 'change-set-2',
          sessionId: 's2',
          runId: 'r2',
          baseCommit: 'base',
          gitDir: '/repo/.git',
          workspacePath: '/work/isolated-2',
        })
        storage.changeSets.addFile({
          changeSetId: 'change-set-2',
          path: 'b.ts',
          kind: 'modified',
          added: 1,
          removed: 0,
          binary: false,
          large: false,
        })
        storage.sessions.remove('s1')
        expect(storage.changes.list('s2')).toHaveLength(1)
        expect(storage.permissionRules.get('rule-2')).toBeDefined()
        expect(storage.runSnapshots.list('r2')).toHaveLength(1)
        expect(storage.changeSets.get('change-set-2')).toBeDefined()
        expect(storage.changeSets.listFiles('change-set-2')).toHaveLength(1)
        expect(storage.sessions.get('s1')).toBeUndefined()
        expect(storage.events.maxSeq('s1')).toBe(0)
        expect(storage.events.readAfter('s1', 0)).toEqual([])
        expect(storage.changes.list('s1')).toEqual([])
        expect(storage.permissionRules.get('rule-1')).toBeUndefined()
        expect(storage.runSnapshots.list('r1')).toEqual([])
        expect(storage.changeSets.get('change-set-1')).toBeUndefined()
        expect(storage.changeSets.listFiles('change-set-1')).toEqual([])
        expectStorageError(() => storage.sessions.remove('s1'), StorageErrorCode.NotFound)
      })
    })

    describe('session list heads', () => {
      const team = {
        teamId: 'team-1',
        name: { 'zh-CN': '团队' },
        version: 1,
        pattern: 'review-loop' as const,
      }

      it('starts clean for a new session and marks dirty on any appended event', () => {
        seed()
        expect(storage.sessionListHeads.read(['s1'])).toEqual([
          { sessionId: 's1', dirty: false, crash: false },
        ])
        storage.events.append([userEvent('s1', 1)])
        expect(storage.sessionListHeads.read(['s1'])).toEqual([
          { sessionId: 's1', dirty: true, crash: false },
        ])
      })

      it('stores clean heads and marks them dirty again after an append', () => {
        seed()
        storage.sessionListHeads.writeClean([
          { sessionId: 's1', crash: true, team, rootState: 'thinking' },
        ])
        expect(storage.sessionListHeads.read(['s1'])).toEqual([
          { sessionId: 's1', dirty: false, crash: true, team, rootState: 'thinking' },
        ])
        storage.events.append([userEvent('s1', 1)])
        expect(storage.sessionListHeads.read(['s1'])[0]).toMatchObject({
          sessionId: 's1',
          dirty: true,
        })
      })

      it('clears optional fields when a clean head is written without them', () => {
        seed()
        storage.sessionListHeads.writeClean([
          { sessionId: 's1', crash: true, team, rootState: 'failed' },
        ])
        storage.sessionListHeads.writeClean([{ sessionId: 's1', crash: false }])
        expect(storage.sessionListHeads.read(['s1'])).toEqual([
          { sessionId: 's1', dirty: false, crash: false },
        ])
      })

      it('returns dirty for missing rows and removes the head with the session', () => {
        seed()
        expect(storage.sessionListHeads.read(['missing'])).toEqual([
          { sessionId: 'missing', dirty: true, crash: false },
        ])
        storage.sessionListHeads.writeClean([{ sessionId: 's1', crash: true }])
        storage.sessions.remove('s1')
        expect(storage.sessionListHeads.read(['s1'])).toEqual([
          { sessionId: 's1', dirty: true, crash: false },
        ])
      })
    })

    describe('events', () => {
      it('appends and reads events in seq order', () => {
        seed()
        expect(storage.events.maxSeq('s1')).toBe(0)
        storage.events.append([userEvent('s1', 1), userEvent('s1', 2)])
        storage.events.append([userEvent('s1', 3, '你好')])
        expect(storage.events.maxSeq('s1')).toBe(3)
        expect(storage.events.readAfter('s1', 0)).toEqual([
          userEvent('s1', 1),
          userEvent('s1', 2),
          userEvent('s1', 3, '你好'),
        ])
        expect(storage.events.readAfter('s1', 1).map((e) => e.seq)).toEqual([2, 3])
        expect(storage.events.readAfter('s1', 3)).toEqual([])
        expect(storage.events.readAfter('s1', 0, 2).map((e) => e.seq)).toEqual([1, 2])
        expect(storage.events.readAfter('s1', 1, 0)).toEqual([])
      })

      it('reads only the requested event types, in seq order (P1-4)', () => {
        seed()
        storage.events.append([
          userEvent('s1', 1),
          {
            v: 1,
            sessionId: 's1',
            runId: 'run-1',
            ts: 1_002,
            seq: 2,
            type: EventTypes.SESSION_ARCHIVED,
            payload: {},
          },
          userEvent('s1', 3),
          {
            v: 1,
            sessionId: 's1',
            runId: 'run-1',
            ts: 1_004,
            seq: 4,
            type: EventTypes.SESSION_ARCHIVED,
            payload: {},
          },
        ])
        expect(
          storage.events.readTypes('s1', [EventTypes.SESSION_ARCHIVED]).map((e) => e.seq),
        ).toEqual([2, 4])
        expect(storage.events.readTypes('s1', [EventTypes.MESSAGE_USER]).map((e) => e.seq)).toEqual(
          [1, 3],
        )
        expect(
          storage.events.readTypes('s1', [EventTypes.SESSION_ARCHIVED], 1).map((e) => e.seq),
        ).toEqual([2])
        expect(storage.events.readTypes('s1', [EventTypes.SESSION_ARCHIVED], 0)).toEqual([])
        expect(storage.events.readTypes('s1', [])).toEqual([])
        expect(storage.events.readTypes('s1', [EventTypes.SESSION_CRASHED])).toEqual([])
        expect(storage.events.readTypes('unknown', [EventTypes.SESSION_ARCHIVED])).toEqual([])
      })

      it('reads one turn since the previous root terminal event', () => {
        seed()
        const completed = (seq: number, turnId: string): PersistedEvent => ({
          v: 1,
          sessionId: 's1',
          runId: 'run-1',
          ts: 1_000 + seq,
          seq,
          turnId,
          type: EventTypes.TURN_COMPLETED,
          payload: { durationMs: 1 },
        })
        storage.events.append([
          userEvent('s1', 1),
          completed(2, 't1'),
          {
            v: 1,
            sessionId: 's1',
            runId: 'child-run',
            parentRunId: 'run-1',
            ts: 1_003,
            seq: 3,
            turnId: 'child',
            type: EventTypes.TURN_COMPLETED,
            payload: { durationMs: 1 },
          },
          userEvent('s1', 4, 'next'),
          {
            v: 1,
            sessionId: 's1',
            runId: 'run-1',
            ts: 1_005,
            seq: 5,
            turnId: 't2',
            type: EventTypes.TURN_STARTED,
            payload: {},
          },
          completed(6, 't2'),
        ])
        // 子运行的 turn.completed（seq 3）不能当作根轮次边界。
        expect(storage.events.readTurn('s1', 6).map((event) => event.seq)).toEqual([3, 4, 5, 6])
        expect(storage.events.readTurn('s1', 2).map((event) => event.seq)).toEqual([1, 2])
        expect(storage.events.readTurn('s1', 0)).toEqual([])
        // 没有事件的会话同样返回空，不抛错。
        expect(storage.events.readTurn('missing', 2)).toEqual([])
      })

      it('keeps sessions independent', () => {
        seed()
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '',
        })
        storage.events.append([userEvent('s1', 1), userEvent('s2', 1), userEvent('s1', 2)])
        expect(storage.events.maxSeq('s1')).toBe(2)
        expect(storage.events.maxSeq('s2')).toBe(1)
        expect(storage.events.readAfter('s2', 0).map((e) => e.sessionId)).toEqual(['s2'])
        expect(storage.events.maxSeq('unknown')).toBe(0)
        expect(storage.events.readAfter('unknown', 0)).toEqual([])
      })

      it('accepts an empty batch', () => {
        seed()
        storage.events.append([])
        expect(storage.events.maxSeq('s1')).toBe(0)
      })

      it('accepts gaps left by live events (shared seq counter)', () => {
        seed()
        storage.events.append([userEvent('s1', 1), userEvent('s1', 4)])
        storage.events.append([userEvent('s1', 9)])
        expect(storage.events.maxSeq('s1')).toBe(9)
        expect(storage.events.readAfter('s1', 0).map((e) => e.seq)).toEqual([1, 4, 9])
        expect(storage.events.readAfter('s1', 1).map((e) => e.seq)).toEqual([4, 9])
        expect(storage.events.readAfter('s1', 2).map((e) => e.seq)).toEqual([4, 9])
        expect(storage.events.readAfter('s1', 4, 1).map((e) => e.seq)).toEqual([9])
        expect(storage.events.readAfter('s1', 9)).toEqual([])
      })

      it('rejects duplicate or decreasing seq without writing any of the batch', () => {
        seed()
        storage.events.append([userEvent('s1', 1)])
        expectStorageError(
          () => storage.events.append([userEvent('s1', 2), userEvent('s1', 2)]),
          StorageErrorCode.SeqConflict,
        )
        expectStorageError(
          () => storage.events.append([userEvent('s1', 3), userEvent('s1', 0)]),
          StorageErrorCode.SeqConflict,
        )
        expectStorageError(
          () => storage.events.append([userEvent('s1', 1)]),
          StorageErrorCode.SeqConflict,
        )
        expect(storage.events.maxSeq('s1')).toBe(1)
      })

      it('rejects live events and unknown sessions', () => {
        seed()
        const delta = {
          ...userEvent('s1', 1),
          type: EventTypes.MESSAGE_ASSISTANT_DELTA,
          payload: { messageId: 'a', text: 'x' },
        } as unknown as PersistedEvent
        expectStorageError(() => storage.events.append([delta]), StorageErrorCode.InvalidEvent)
        expectStorageError(
          () => storage.events.append([userEvent('nope', 1)]),
          StorageErrorCode.InvalidEvent,
        )
        expect(storage.events.maxSeq('s1')).toBe(0)
      })

      it('returns copies that callers cannot mutate', () => {
        seed()
        const event = userEvent('s1', 1)
        storage.events.append([event])
        ;(event.payload as { messageId: string }).messageId = 'changed'
        const [read] = storage.events.readAfter('s1', 0)
        expect(read?.payload).toMatchObject({ messageId: 'msg-1' })
        ;(read?.payload as { messageId: string }).messageId = 'changed'
        expect(storage.events.readAfter('s1', 0)[0]?.payload).toMatchObject({ messageId: 'msg-1' })
      })
    })

    describe('providers', () => {
      const deepseek = {
        id: 'deepseek',
        kind: 'openai' as const,
        displayName: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        credentialRef: 'deepseek',
        template: 'deepseek',
        compat: { thinkingFormat: 'deepseek' as const, maxTokensField: 'max_tokens' as const },
        models: [
          {
            id: 'deepseek-chat',
            compat: { supportsStrictMode: true },
            contextWindow: 128_000,
            maxOutputTokens: 8_192,
            supportsTools: true,
            supportsParallelToolCalls: true,
            supportsReasoning: false,
            verifiedAt: 5,
          },
        ],
        catalog: [
          { id: 'deepseek-chat' },
          { id: 'deepseek-reasoner', displayName: 'DeepSeek Reasoner', contextWindow: 128_000 },
        ],
      }
      const ollama = {
        id: 'ollama',
        kind: 'openai' as const,
        displayName: 'Ollama',
        baseUrl: 'http://localhost:11434/v1',
        models: [],
      }

      it('starts empty', () => {
        expect(storage.providers.list()).toEqual([])
        expect(storage.providers.get('deepseek')).toBeUndefined()
      })

      it('replaces the whole list, keeping its order', () => {
        storage.providers.replaceAll([ollama, deepseek])
        expect(storage.providers.list()).toEqual([ollama, deepseek])
        expect(storage.providers.get('deepseek')).toEqual(deepseek)
        expect(storage.providers.get('ollama')).not.toHaveProperty('credentialRef')
        expect(storage.providers.get('ollama')).not.toHaveProperty('compat')
        expect(storage.providers.get('ollama')).not.toHaveProperty('template')
        expect(storage.providers.get('ollama')).not.toHaveProperty('catalog')

        storage.providers.replaceAll([deepseek])
        expect(storage.providers.list()).toEqual([deepseek])
        storage.providers.replaceAll([])
        expect(storage.providers.list()).toEqual([])
      })

      it('returns copies', () => {
        storage.providers.replaceAll([deepseek])
        const listed = storage.providers.list()
        listed[0]!.models.pop()
        expect(storage.providers.get('deepseek')?.models).toHaveLength(1)
      })

      it('rejects duplicate ids and keeps the previous list', () => {
        storage.providers.replaceAll([ollama])
        expectStorageError(
          () => storage.providers.replaceAll([deepseek, deepseek]),
          StorageErrorCode.Conflict,
        )
        expect(storage.providers.list()).toEqual([ollama])
      })

      it('rolls back with the surrounding transaction', () => {
        storage.providers.replaceAll([ollama])
        expect(() =>
          storage.transaction(() => {
            storage.providers.replaceAll([deepseek])
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.providers.list()).toEqual([ollama])
      })
    })

    describe('changes', () => {
      const hunk = { oldStart: 1, oldLines: 1, newStart: 1, newLines: 2 }
      const change = (changeId: string, extra: object = {}) => ({
        changeId,
        sessionId: 's1',
        path: 'src/a.ts',
        kind: 'modify' as const,
        beforeHash: 'b'.repeat(64),
        afterHash: 'a'.repeat(64),
        added: 2,
        removed: 1,
        hunks: [hunk],
        ...extra,
      })

      it('creates pending records with hunks and lists them in order', () => {
        seed()
        const first = storage.changes.create(
          change('c2', { runId: 'r1', turnId: 't1', toolCallId: 'call1' }),
        )
        expect(first).toEqual({
          ...change('c2', { runId: 'r1', turnId: 't1', toolCallId: 'call1' }),
          status: 'pending',
          hunks: [{ ...hunk, status: 'pending' }],
          createdAt: 100,
        })
        clock = 200
        storage.changes.create({
          changeId: 'c1',
          sessionId: 's1',
          path: 'new.txt',
          kind: 'create',
          afterHash: 'c'.repeat(64),
          added: 0,
          removed: 0,
          hunks: [],
        })
        const { afterHash: _, ...deletion } = change('c3', { kind: 'delete' })
        storage.changes.create(deletion)
        const list = storage.changes.list('s1')
        expect(list.map((c) => c.changeId)).toEqual(['c2', 'c1', 'c3'])
        expect(list[1]).toEqual({
          changeId: 'c1',
          sessionId: 's1',
          path: 'new.txt',
          kind: 'create',
          afterHash: 'c'.repeat(64),
          status: 'pending',
          added: 0,
          removed: 0,
          hunks: [],
          createdAt: 200,
        })
        expect(list[2]).not.toHaveProperty('afterHash')
        expect(storage.changes.get('c2')).toEqual(first)
        expect(storage.changes.get('nope')).toBeUndefined()
        expect(storage.changes.list('other')).toEqual([])
      })

      it('sets the status of a change and its hunks; records reverts', () => {
        seed()
        storage.changes.create(
          change('c1', { hunks: [hunk, { ...hunk, oldStart: 9, newStart: 10 }] }),
        )
        const reverted = storage.changes.setStatus('c1', 'reverted')
        expect(reverted.status).toBe('reverted')
        expect(reverted.hunks.map((h) => h.status)).toEqual(['reverted', 'reverted'])
        expect(storage.changes.get('c1')).toEqual(reverted)
        const inverse = storage.changes.create(change('c2', { revertOf: 'c1' }))
        expect(inverse.revertOf).toBe('c1')
        expectStorageError(
          () => storage.changes.setStatus('nope', 'accepted'),
          StorageErrorCode.NotFound,
        )
      })

      it('reverts hunks one at a time; the change follows only when every hunk is reverted', () => {
        seed()
        storage.changes.create(
          change('c1', { hunks: [hunk, { ...hunk, oldStart: 9, newStart: 10 }] }),
        )
        const one = storage.changes.setHunkStatus('c1', 0, 'reverted')
        expect(one.status).toBe('pending')
        expect(one.hunks.map((h) => h.status)).toEqual(['reverted', 'pending'])
        const both = storage.changes.setHunkStatus('c1', 1, 'reverted')
        expect(both.status).toBe('reverted')
        expect(both.hunks.map((h) => h.status)).toEqual(['reverted', 'reverted'])
        const back = storage.changes.setHunkStatus('c1', 0, 'pending')
        expect(back.status).toBe('pending')
        expect(back.hunks.map((h) => h.status)).toEqual(['pending', 'reverted'])
        expect(storage.changes.get('c1')).toEqual(back)
        expectStorageError(
          () => storage.changes.setHunkStatus('c1', 2, 'reverted'),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.changes.setHunkStatus('nope', 0, 'reverted'),
          StorageErrorCode.NotFound,
        )
      })

      it('rejects unknown sessions, unknown revert targets and duplicate ids', () => {
        expectStorageError(() => storage.changes.create(change('c1')), StorageErrorCode.NotFound)
        seed()
        storage.changes.create(change('c1'))
        expectStorageError(() => storage.changes.create(change('c1')), StorageErrorCode.Conflict)
        expectStorageError(
          () => storage.changes.create(change('c2', { revertOf: 'nope' })),
          StorageErrorCode.NotFound,
        )
        expect(storage.changes.list('s1')).toHaveLength(1)
      })

      it('returns copies and rolls back with transactions', () => {
        seed()
        const record = storage.changes.create(change('c1'))
        ;(record.hunks as unknown as { oldStart: number }[])[0]!.oldStart = 99
        expect(storage.changes.get('c1')!.hunks[0]!.oldStart).toBe(1)
        expect(() =>
          storage.transaction(() => {
            storage.changes.create(change('c2'))
            storage.changes.setStatus('c1', 'reverted')
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.changes.list('s1').map((c) => [c.changeId, c.status])).toEqual([
          ['c1', 'pending'],
        ])
      })
    })

    describe('permissionRules', () => {
      const rule = (
        id: string,
        scope: PermissionRule['scope'],
        extra: Partial<PermissionRule> = {},
      ): PermissionRule => ({
        id,
        scope,
        effect: 'allow',
        match: { tool: 'run_command', command: ['npm test'] },
        source: 'approval',
        ...extra,
      })

      it('adds rules and lists the ones that apply, global first', () => {
        seed()
        storage.projects.create({ projectId: 'p2', name: 'Other', path: '/work/other' })
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p2',
          workspacePath: '/work/other',
          title: 'other',
        })
        const session = storage.permissionRules.add({
          rule: rule('r1', 'session'),
          sessionId: 's1',
        })
        expect(session).toEqual({ rule: rule('r1', 'session'), sessionId: 's1', createdAt: 100 })
        clock = 200
        storage.permissionRules.add({ rule: rule('r2', 'project'), projectId: 'p1' })
        storage.permissionRules.add({
          rule: rule('r3', 'global', {
            effect: 'deny',
            match: { path: ['**/.env'] },
            source: 'user',
          }),
        })
        storage.permissionRules.add({ rule: rule('r4', 'project'), projectId: 'p2' })
        storage.permissionRules.add({ rule: rule('r5', 'session'), sessionId: 's2' })
        storage.permissionRules.add({ rule: rule('r0', 'global', { match: {} }) })

        const ids = (options?: { projectId?: string; sessionId?: string }) =>
          storage.permissionRules.list(options).map((r) => r.rule.id)
        expect(ids()).toEqual(['r3', 'r0'])
        expect(ids({ projectId: 'p1', sessionId: 's1' })).toEqual(['r3', 'r0', 'r2', 'r1'])
        expect(ids({ projectId: 'p2', sessionId: 's2' })).toEqual(['r3', 'r0', 'r4', 'r5'])
        expect(ids({ sessionId: 's1' })).toEqual(['r3', 'r0', 'r1'])
        expect(storage.permissionRules.get('r2')).toEqual({
          rule: rule('r2', 'project'),
          projectId: 'p1',
          createdAt: 200,
        })
        expect(storage.permissionRules.get('r3')).toEqual({
          rule: rule('r3', 'global', {
            effect: 'deny',
            match: { path: ['**/.env'] },
            source: 'user',
          }),
          createdAt: 200,
        })
        expect(storage.permissionRules.get('nope')).toBeUndefined()
      })

      it('rejects inconsistent owners, presets, unknown owners and duplicate ids', () => {
        seed()
        const invalid = [
          { rule: rule('a', 'global'), projectId: 'p1' },
          { rule: rule('a', 'global'), sessionId: 's1' },
          { rule: rule('a', 'project') },
          { rule: rule('a', 'project'), projectId: 'p1', sessionId: 's1' },
          { rule: rule('a', 'session') },
          { rule: rule('a', 'session'), projectId: 'p1' },
          { rule: rule('a', 'global', { source: 'preset' }) },
        ]
        for (const input of invalid) {
          expectStorageError(
            () => storage.permissionRules.add(input),
            StorageErrorCode.InvalidRecord,
          )
        }
        expectStorageError(
          () => storage.permissionRules.add({ rule: rule('a', 'project'), projectId: 'nope' }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.permissionRules.add({ rule: rule('a', 'session'), sessionId: 'nope' }),
          StorageErrorCode.NotFound,
        )
        storage.permissionRules.add({ rule: rule('a', 'global') })
        expectStorageError(
          () => storage.permissionRules.add({ rule: rule('a', 'session'), sessionId: 's1' }),
          StorageErrorCode.Conflict,
        )
        expect(storage.permissionRules.list({ sessionId: 's1' })).toHaveLength(1)
      })

      it('deletes rules, returns copies and rolls back with transactions', () => {
        seed()
        storage.permissionRules.add({ rule: rule('a', 'global') })
        const record = storage.permissionRules.get('a')!
        ;(record.rule.match.command as string[]).push('rm -rf /')
        expect(storage.permissionRules.get('a')!.rule.match.command).toEqual(['npm test'])
        expect(() =>
          storage.transaction(() => {
            storage.permissionRules.delete('a')
            storage.permissionRules.add({ rule: rule('b', 'session'), sessionId: 's1' })
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.permissionRules.list({ sessionId: 's1' }).map((r) => r.rule.id)).toEqual([
          'a',
        ])
        storage.permissionRules.delete('a')
        expect(storage.permissionRules.get('a')).toBeUndefined()
        expectStorageError(() => storage.permissionRules.delete('a'), StorageErrorCode.NotFound)
      })
    })

    describe('memory entries', () => {
      it('keeps scopes isolated and lists session, project, then global entries', () => {
        seed()
        storage.projects.create({ projectId: 'p2', name: 'Other', path: '/work/other' })
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p2',
          workspacePath: '/work/other',
          title: '另一个会话',
        })
        storage.memories.propose({ memoryId: 'g1', scope: 'global', content: '全局' })
        storage.memories.propose({
          memoryId: 'p1m',
          scope: 'project',
          projectId: 'p1',
          content: '项目 1',
        })
        storage.memories.propose({
          memoryId: 'p2m',
          scope: 'project',
          projectId: 'p2',
          content: '项目 2',
        })
        storage.memories.propose({
          memoryId: 's1m',
          scope: 'session',
          sessionId: 's1',
          content: '会话 1',
        })
        storage.memories.propose({
          memoryId: 's2m',
          scope: 'session',
          sessionId: 's2',
          content: '会话 2',
        })

        const ids = (options?: Parameters<Storage['memories']['list']>[0]) =>
          storage.memories.list(options).map((entry) => entry.memoryId)
        // 没有给出项目或会话时只能读到全局记忆。
        expect(ids()).toEqual(['g1'])
        expect(ids({ projectId: 'p1', sessionId: 's1' })).toEqual(['s1m', 'p1m', 'g1'])
        expect(ids({ projectId: 'p2', sessionId: 's2' })).toEqual(['s2m', 'p2m', 'g1'])
        expect(ids({ projectId: 'p2' })).toEqual(['p2m', 'g1'])

        // 其他项目与会话的记忆在查询层就不可达。
        const visible = storage.memories.list({ projectId: 'p1', sessionId: 's1' })
        expect(visible.map((entry) => entry.memoryId)).not.toContain('p2m')
        expect(visible.map((entry) => entry.memoryId)).not.toContain('s2m')

        clock = 200
        storage.memories.confirm('s1m')
        expect(ids({ projectId: 'p1', sessionId: 's1', status: 'active' })).toEqual(['s1m'])
        expect(ids({ projectId: 'p1', sessionId: 's1', status: 'proposed' })).toEqual(['p1m', 'g1'])
      })

      it('searches active entries by CJK and English substrings, isolated by scope (M10-03)', () => {
        seed()
        storage.projects.create({ projectId: 'p2', name: 'Other', path: '/work/other' })
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p2',
          workspacePath: '/work/other',
          title: '另一个会话',
        })
        const create = (
          memoryId: string,
          input: Partial<Parameters<Storage['memories']['create']>[0]>,
        ) => storage.memories.create({ memoryId, content: 'x', scope: 'global', ...input })
        create('g1', { content: '提交信息用中文' })
        create('g2', { content: 'UI 文案保持克制' })
        create('p1m', {
          scope: 'project',
          projectId: 'p1',
          content: '项目约定：提交信息用中文，先跑 pnpm test',
        })
        create('s1m', { scope: 'session', sessionId: 's1', content: '本会话用中文写文档' })
        create('p2m', { scope: 'project', projectId: 'p2', content: '其他项目也要用中文' })
        create('s2m', { scope: 'session', sessionId: 's2', content: '其他会话用中文' })
        storage.memories.propose({ memoryId: 'pending', scope: 'global', content: '中文提议' })

        const ids = (
          query: string,
          extra: Partial<Parameters<Storage['memories']['search']>[0]> = {},
        ) =>
          storage.memories
            .search({ query, projectId: 'p1', sessionId: 's1', ...extra })
            .map((entry) => entry.memoryId)

        expect(ids('中文').sort()).toEqual(['g1', 'p1m', 's1m'])
        expect(ids('中文')).not.toContain('p2m')
        expect(ids('中文')).not.toContain('s2m')
        expect(ids('中文')).not.toContain('pending')
        expect(ids('pnpm')).toEqual(['p1m'])
        expect(ids('中文', { scopes: ['project'] })).toEqual(['p1m'])
        expect(ids('中文', { scopes: [] })).toEqual([])
        // 少于 3 个字符的查询走 LIKE，中文短词与英文缩写都可用。
        expect(ids('UI')).toEqual(['g2'])
        expect(ids('中文', { limit: 1 })).toHaveLength(1)
        expect(ids('中文', { limit: 0 })).toEqual([])
        expect(ids('   ')).toEqual([])
        expect(storage.memories.search({ query: '中文' }).map((entry) => entry.memoryId)).toEqual([
          'g1',
        ])
      })

      it('matches CJK memories when a mixed zh/en query includes an English token absent from the entry (recall bug)', () => {
        seed()
        storage.memories.create({
          memoryId: 'hamster',
          scope: 'global',
          content:
            '用户养了一只名叫「月桂叶饼干」（Nimbus-Copper-55）的虚拟仓鼠，平时主要吃种子混合粮与少量新鲜蔬菜。',
        })
        storage.memories.create({
          memoryId: 'distractor-en',
          scope: 'global',
          content: 'Random English hamster forum notes; unrelated to the user pet profile.',
        })
        storage.memories.create({
          memoryId: 'distractor-zh',
          scope: 'global',
          content: '项目约定：代码评审前先自测，提交信息用中文。',
        })

        const ids = (query: string) =>
          storage.memories
            .search({ query, projectId: 'p1', sessionId: 's1' })
            .map((entry) => entry.memoryId)

        expect(ids('仓鼠 hamster')).toContain('hamster')
        expect(ids('仓鼠 hamster')[0]).toBe('hamster')
        expect(ids('虚拟仓鼠 平时吃什么 宠物 饲养')).toContain('hamster')
        expect(ids('虚拟仓鼠 平时吃什么 宠物 饲养')[0]).toBe('hamster')
      })

      it('records recall usage without touching updatedAt (M10-03)', () => {
        seed()
        const created = storage.memories.create({
          memoryId: 'g1',
          scope: 'global',
          content: '提交信息用中文',
        })
        clock = 500
        storage.memories.touchUsage(['g1', 'missing'], clock)
        let entry = storage.memories.get('g1')!
        expect(entry.useCount).toBe(1)
        expect(entry.lastUsedAt).toBe(500)
        expect(entry.updatedAt).toBe(created.updatedAt)

        clock = 600
        storage.memories.touchUsage(['g1'], clock)
        entry = storage.memories.get('g1')!
        expect(entry.useCount).toBe(2)
        expect(entry.lastUsedAt).toBe(600)
      })

      it('updates importance without touching updatedAt (M10-04)', () => {
        seed()
        const created = storage.memories.create({
          memoryId: 'g1',
          scope: 'global',
          content: '提交信息用中文',
        })
        clock = 500
        const updated = storage.memories.setImportance('g1', 0.2)
        expect(updated.importance).toBe(0.2)
        expect(updated.updatedAt).toBe(created.updatedAt)
        expectStorageError(
          () => storage.memories.setImportance('g1', 2),
          StorageErrorCode.InvalidRecord,
        )
        expectStorageError(
          () => storage.memories.setImportance('missing', 0.2),
          StorageErrorCode.NotFound,
        )
      })

      it('lists every scope for the management view, optionally filtered (M7-04)', () => {
        seed()
        storage.projects.create({ projectId: 'p2', name: 'Other', path: '/work/other' })
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p2',
          workspacePath: '/work/other',
          title: '另一个会话',
        })
        storage.memories.propose({ memoryId: 'g1', scope: 'global', content: '全局' })
        storage.memories.propose({
          memoryId: 'p1m',
          scope: 'project',
          projectId: 'p1',
          content: '项目 1',
        })
        storage.memories.propose({
          memoryId: 's2m',
          scope: 'session',
          sessionId: 's2',
          content: '会话 2',
        })
        clock = 200
        storage.memories.confirm('g1')

        const ids = (options?: Parameters<Storage['memories']['listAll']>[0]) =>
          storage.memories.listAll(options).map((entry) => entry.memoryId)
        expect(ids()).toEqual(['s2m', 'p1m', 'g1'])
        expect(ids({ scope: 'project' })).toEqual(['p1m'])
        expect(ids({ status: 'active' })).toEqual(['g1'])
        expect(ids({ scope: 'session', status: 'proposed' })).toEqual(['s2m'])
      })

      it('records source and returns copies instead of stored records', () => {
        seed()
        const entry = storage.memories.propose({
          memoryId: 'm1',
          scope: 'session',
          sessionId: 's1',
          content: '偏好用制表符',
          sourceRunId: 'r1',
          sourceAgentId: 'builtin.default',
        })
        expect(entry).toEqual({
          memoryId: 'm1',
          scope: 'session',
          sessionId: 's1',
          content: '偏好用制表符',
          status: 'proposed',
          sourceRunId: 'r1',
          sourceAgentId: 'builtin.default',
          importance: 0.5,
          pinned: false,
          useCount: 0,
          source: 'remember',
          createdAt: 100,
          updatedAt: 100,
        })
        ;(entry as { content: string }).content = 'tampered'
        expect(storage.memories.get('m1')?.content).toBe('偏好用制表符')
        expect(storage.memories.get('nope')).toBeUndefined()
      })

      it('stores forget/correct proposal metadata and rejection tombstones', () => {
        seed()
        storage.memories.create({ memoryId: 'active', scope: 'global', content: 'old' })
        expect(
          storage.memories.propose({
            memoryId: 'forget-prop',
            scope: 'global',
            content: 'old',
            correctsMemoryId: 'active',
            proposalKind: 'forget',
          }),
        ).toMatchObject({
          proposalKind: 'forget',
          correctsMemoryId: 'active',
        })
        const key = { scope: 'global' as const, contentHash: 'dup-hash' }
        expect(storage.memories.isRejected(key)).toBe(false)
        storage.memories.recordRejection(key, 101)
        expect(storage.memories.isRejected(key)).toBe(true)
      })

      it('rejects inconsistent owners, empty content, unknown owners and duplicate ids', () => {
        seed()
        const invalid: ProposeMemoryInput[] = [
          { memoryId: 'a', scope: 'global', content: 'x', projectId: 'p1' },
          { memoryId: 'a', scope: 'global', content: 'x', sessionId: 's1' },
          { memoryId: 'a', scope: 'project', content: 'x' },
          { memoryId: 'a', scope: 'project', content: 'x', projectId: 'p1', sessionId: 's1' },
          { memoryId: 'a', scope: 'session', content: 'x' },
          { memoryId: 'a', scope: 'session', content: 'x', projectId: 'p1' },
          { memoryId: 'a', scope: 'global', content: '   ' },
        ]
        for (const input of invalid) {
          expectStorageError(() => storage.memories.propose(input), StorageErrorCode.InvalidRecord)
        }
        expectStorageError(
          () =>
            storage.memories.propose({
              memoryId: 'a',
              scope: 'project',
              projectId: 'nope',
              content: 'x',
            }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () =>
            storage.memories.propose({
              memoryId: 'a',
              scope: 'session',
              sessionId: 'nope',
              content: 'x',
            }),
          StorageErrorCode.NotFound,
        )
        storage.memories.propose({ memoryId: 'a', scope: 'global', content: 'x' })
        expectStorageError(
          () =>
            storage.memories.propose({
              memoryId: 'a',
              scope: 'session',
              sessionId: 's1',
              content: 'x',
            }),
          StorageErrorCode.Conflict,
        )
        expect(storage.memories.list()).toHaveLength(1)
      })

      it('confirms, edits and hard-deletes entries', () => {
        seed()
        storage.memories.propose({ memoryId: 'm1', scope: 'global', content: 'v1' })
        clock = 200
        expect(storage.memories.confirm('m1')).toMatchObject({ status: 'active', updatedAt: 200 })
        // 重复确认不再改变时间。
        clock = 300
        expect(storage.memories.confirm('m1')).toMatchObject({ status: 'active', updatedAt: 200 })
        expect(storage.memories.update('m1', 'v2')).toMatchObject({
          content: 'v2',
          status: 'active',
          updatedAt: 300,
        })
        expectStorageError(
          () => storage.memories.update('m1', '  '),
          StorageErrorCode.InvalidRecord,
        )
        expectStorageError(() => storage.memories.update('nope', 'x'), StorageErrorCode.NotFound)

        const deleted = storage.memories.delete('m1')
        expect(deleted.content).toBe('v2')
        expect(storage.memories.get('m1')).toBeUndefined()
        expect(storage.memories.list()).toEqual([])
        expectStorageError(() => storage.memories.delete('m1'), StorageErrorCode.NotFound)
        expectStorageError(() => storage.memories.confirm('m1'), StorageErrorCode.NotFound)
      })

      it('orders memories of the same scope by creation time', () => {
        storage.memories.propose({ memoryId: 'first', scope: 'global', content: '先' })
        clock = 200
        storage.memories.propose({ memoryId: 'second', scope: 'global', content: '后' })
        expect(storage.memories.list().map((entry) => entry.memoryId)).toEqual(['first', 'second'])
        expect(storage.memories.listAll().map((entry) => entry.memoryId)).toEqual([
          'first',
          'second',
        ])
      })

      it('creates active user entries, pins and supersedes (M10-01)', () => {
        seed()
        const created = storage.memories.create({
          memoryId: 'u1',
          scope: 'global',
          content: '用户创建',
          importance: 0.9,
        })
        expect(created).toMatchObject({
          status: 'active',
          source: 'user',
          importance: 0.9,
          pinned: false,
          useCount: 0,
        })
        expect(storage.memories.listAll().map((entry) => entry.memoryId)).toEqual(['u1'])

        const pinned = storage.memories.pin('u1', true)
        expect(pinned.pinned).toBe(true)
        // 钉选不改变更新时间：排序仍按内容与使用情况决定。
        expect(pinned.updatedAt).toBe(created.updatedAt)
        expect(storage.memories.pin('u1', false).pinned).toBe(false)

        // 创建也支持显式来源；省略时按 user。
        expect(
          storage.memories.create({
            memoryId: 'u2',
            scope: 'global',
            content: '提取来源',
            source: 'extract',
          }).source,
        ).toBe('extract')
        expectStorageError(
          () =>
            storage.memories.create({
              memoryId: 'bad',
              scope: 'project',
              projectId: 'nope',
              content: 'x',
            }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () =>
            storage.memories.create({
              memoryId: 'bad',
              scope: 'session',
              sessionId: 'nope',
              content: 'x',
            }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.memories.create({ memoryId: 'u1', scope: 'global', content: 'again' }),
          StorageErrorCode.Conflict,
        )

        storage.memories.propose({ memoryId: 'old', scope: 'global', content: '旧' })
        storage.memories.create({ memoryId: 'new', scope: 'global', content: '新' })
        const superseded = storage.memories.supersede('old', 'new')
        expect(superseded.supersededBy).toBe('new')
        // 被取代的条目不再出现在 Agent 查询与管理列表里，但仍可按 id 读到审计记录。
        expect(storage.memories.list().map((entry) => entry.memoryId)).not.toContain('old')
        expect(storage.memories.listAll().map((entry) => entry.memoryId)).not.toContain('old')
        expect(storage.memories.get('old')?.supersededBy).toBe('new')
        // 再次取代保持原来的指向。
        expect(storage.memories.supersede('old', 'u1').supersededBy).toBe('new')

        storage.memories.clearSupersessionBy('new')
        expect(storage.memories.get('old')?.supersededBy).toBeUndefined()
        expect(storage.memories.list().map((entry) => entry.memoryId)).toContain('old')

        expectStorageError(
          () => storage.memories.supersede('nope', 'new'),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.memories.supersede('new', 'nope'),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.memories.pin('nope', true), StorageErrorCode.NotFound)
        expectStorageError(
          () =>
            storage.memories.create({
              memoryId: 'bad',
              scope: 'global',
              content: 'x',
              importance: 2,
            }),
          StorageErrorCode.InvalidRecord,
        )
        expectStorageError(
          () =>
            storage.memories.propose({
              memoryId: 'bad',
              scope: 'global',
              content: 'x',
              importance: -0.1,
            }),
          StorageErrorCode.InvalidRecord,
        )
      })

      it('rolls back with transactions and drops session memory with its session', () => {
        seed()
        storage.memories.propose({
          memoryId: 's',
          scope: 'session',
          sessionId: 's1',
          content: '会话记忆',
        })
        storage.memories.propose({
          memoryId: 'p',
          scope: 'project',
          projectId: 'p1',
          content: '项目记忆',
        })
        expect(() =>
          storage.transaction(() => {
            storage.memories.confirm('s')
            storage.memories.delete('p')
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.memories.get('s')?.status).toBe('proposed')
        expect(storage.memories.get('p')).toBeDefined()

        storage.sessions.remove('s1')
        expect(storage.memories.get('s')).toBeUndefined()
        // 项目记忆不属于某个会话，会话删除后仍在。
        expect(storage.memories.get('p')).toBeDefined()
      })
    })

    describe('skill prefs', () => {
      it('stores enabled and pinned per scope and source, and delete is idempotent', () => {
        expect(storage.skillPrefs.get('global', 'user', 'demo')).toBeUndefined()
        expect(storage.skillPrefs.list('global')).toEqual([])
        const saved = storage.skillPrefs.set({
          scope: 'global',
          source: 'user',
          name: 'demo',
          enabled: false,
          pinned: true,
        })
        expect(saved).toEqual({
          scope: 'global',
          source: 'user',
          name: 'demo',
          enabled: false,
          pinned: true,
        })
        storage.skillPrefs.set({
          scope: 'p1',
          source: 'project',
          name: 'demo',
          enabled: true,
          pinned: false,
        })
        expect(storage.skillPrefs.list('global')).toEqual([saved])
        expect(storage.skillPrefs.get('global', 'builtin', 'demo')).toBeUndefined()
        const updated = storage.skillPrefs.set({ ...saved, enabled: true })
        expect(storage.skillPrefs.get('global', 'user', 'demo')).toEqual(updated)
        const copy = storage.skillPrefs.get('global', 'user', 'demo')!
        ;(copy as { enabled: boolean }).enabled = false
        expect(storage.skillPrefs.get('global', 'user', 'demo')?.enabled).toBe(true)
        expect(() =>
          storage.transaction(() => {
            storage.skillPrefs.delete('global', 'user', 'demo')
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.skillPrefs.get('global', 'user', 'demo')?.enabled).toBe(true)
        storage.skillPrefs.delete('global', 'user', 'demo')
        storage.skillPrefs.delete('global', 'user', 'demo')
        expect(storage.skillPrefs.get('global', 'user', 'demo')).toBeUndefined()
        expect(storage.skillPrefs.list('p1')).toHaveLength(1)
      })
    })

    describe('mcp servers', () => {
      it('creates, reads and updates stdio and http servers', () => {
        const created = storage.mcpServers.create({
          serverId: 'm1',
          name: 'Local',
          kind: 'stdio',
          command: 'node',
          args: ['server.mjs'],
          env: [{ name: 'TOKEN', credentialRef: 'ref-token' }],
        })
        expect(created).toMatchObject({
          serverId: 'm1',
          name: 'Local',
          kind: 'stdio',
          command: 'node',
          args: ['server.mjs'],
          env: [{ name: 'TOKEN', credentialRef: 'ref-token' }],
          enabled: true,
          createdAt: 100,
          updatedAt: 100,
        })
        clock = 200
        const updated = storage.mcpServers.update('m1', {
          kind: 'http',
          url: 'https://example.com/mcp',
          command: null,
          cwd: null,
          auth: 'bearer',
          credentialRef: 'ref-auth',
          headerName: null,
          env: [],
          enabled: false,
        })
        expect(updated).toMatchObject({
          kind: 'http',
          url: 'https://example.com/mcp',
          auth: 'bearer',
          credentialRef: 'ref-auth',
          enabled: false,
          updatedAt: 200,
        })
        expect(updated.command).toBeUndefined()
        expect(storage.mcpServers.list()).toEqual([updated])
      })

      it('rejects duplicate ids and unknown records', () => {
        storage.mcpServers.create({ serverId: 'm1', name: 'A', kind: 'stdio', command: 'node' })
        expectStorageError(
          () =>
            storage.mcpServers.create({
              serverId: 'm1',
              name: 'B',
              kind: 'stdio',
              command: 'node',
            }),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.mcpServers.update('missing', { name: 'X' }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.mcpServers.remove('missing'), StorageErrorCode.NotFound)
      })

      it('stores tool preferences and removes them with the server', () => {
        storage.mcpServers.create({ serverId: 'm1', name: 'A', kind: 'stdio', command: 'node' })
        expect(storage.mcpToolPrefs.get('m1', 'echo')).toBeUndefined()
        const pref = storage.mcpToolPrefs.set({
          serverId: 'm1',
          name: 'echo',
          category: 'read',
          effect: 'allow',
        })
        expect(pref).toEqual({
          serverId: 'm1',
          name: 'echo',
          category: 'read',
          effect: 'allow',
        })
        expect(storage.mcpToolPrefs.list('m1')).toEqual([pref])
        expect(storage.mcpToolPrefs.get('m1', 'echo')).toEqual(pref)
        expect(storage.mcpServers.get('m1')?.serverId).toBe('m1')
        storage.mcpServers.remove('m1')
        expect(storage.mcpToolPrefs.list('m1')).toEqual([])
      })

      it('rejects preferences for unknown servers', () => {
        expectStorageError(
          () =>
            storage.mcpToolPrefs.set({
              serverId: 'missing',
              name: 'echo',
              category: 'read',
              effect: 'allow',
            }),
          StorageErrorCode.NotFound,
        )
      })

      it('handles optional fields and deletes preferences by server', () => {
        const full = storage.mcpServers.create({
          serverId: 'm2',
          name: 'Full',
          kind: 'stdio',
          cwd: '/work',
          url: 'https://example.com/mcp',
          headerName: 'X-Key',
          credentialRef: 'ref',
          enabled: false,
        })
        expect(full).toMatchObject({
          cwd: '/work',
          url: 'https://example.com/mcp',
          headerName: 'X-Key',
          credentialRef: 'ref',
          enabled: false,
        })

        const patched = storage.mcpServers.update('m2', {
          command: 'node',
          args: ['server.mjs'],
          cwd: '/next',
          url: 'https://next.example.com/mcp',
          headerName: 'X-Next',
          credentialRef: 'ref-next',
          enabled: true,
        })
        expect(patched).toMatchObject({
          command: 'node',
          args: ['server.mjs'],
          cwd: '/next',
          url: 'https://next.example.com/mcp',
          headerName: 'X-Next',
          credentialRef: 'ref-next',
          enabled: true,
        })

        const cleared = storage.mcpServers.update('m2', { url: null, credentialRef: null })
        expect(cleared.url).toBeUndefined()
        expect(cleared.credentialRef).toBeUndefined()

        const minimal = storage.mcpServers.create({
          serverId: 'm3',
          name: 'Minimal',
          kind: 'http',
        })
        expect(minimal.command).toBeUndefined()
        expect(minimal.cwd).toBeUndefined()
        expect(minimal.url).toBeUndefined()
        expect(minimal.headerName).toBeUndefined()
        expect(minimal.credentialRef).toBeUndefined()
        expect(minimal.enabled).toBe(true)

        const renamed = storage.mcpServers.update('m3', { name: 'Renamed' })
        expect(renamed.name).toBe('Renamed')
        expect(renamed.command).toBeUndefined()
        expect(renamed.url).toBeUndefined()
        expect(renamed.enabled).toBe(true)

        storage.mcpToolPrefs.set({
          serverId: 'm2',
          name: 'echo',
          category: 'read',
          effect: 'allow',
        })
        storage.mcpToolPrefs.set({
          serverId: 'm3',
          name: 'echo',
          category: 'write',
          effect: 'deny',
        })
        storage.mcpToolPrefs.deleteForServer('m2')
        expect(storage.mcpToolPrefs.list('m2')).toEqual([])
        expect(storage.mcpToolPrefs.list('m3')).toHaveLength(1)

        storage.mcpServers.remove('m2')
        expect(storage.mcpServers.get('m2')).toBeUndefined()
      })
    })

    describe('agents', () => {
      const draft = { id: 'user.reviewer', name: { 'zh-CN': '审查员' }, instructions: 'review' }

      it('creates a draft, publishes versions and keeps them ordered', () => {
        const created = storage.agents.create({ agentId: 'user.reviewer', source: 'user', draft })
        expect(created.archived).toBe(false)
        expect(storage.agents.list()).toHaveLength(1)
        expect(storage.agents.get('user.reviewer')?.draft).toEqual(draft)

        storage.agents.saveDraft('user.reviewer', { ...draft, instructions: 'second' })
        expect(storage.agents.get('user.reviewer')?.draft).toEqual({
          ...draft,
          instructions: 'second',
        })

        storage.agents.addVersion({
          agentId: 'user.reviewer',
          version: 2,
          definition: { ...draft, version: 2 },
        })
        storage.agents.addVersion({
          agentId: 'user.reviewer',
          version: 1,
          definition: { ...draft, version: 1 },
        })
        expect(storage.agents.versions('user.reviewer').map((item) => item.version)).toEqual([1, 2])
        expect(storage.agents.version('user.reviewer', 2)?.definition).toEqual({
          ...draft,
          version: 2,
        })

        const cleared = storage.agents.clearDraft('user.reviewer')
        expect(cleared.draft).toBeUndefined()
        expect(storage.agents.setArchived('user.reviewer', true).archived).toBe(true)
        expect(storage.agents.setArchived('user.reviewer', false).archived).toBe(false)

        const bare = storage.agents.create({ agentId: 'user.bare', source: 'user' })
        expect(bare.draft).toBeUndefined()
        expect(storage.agents.get('user.bare')?.draft).toBeUndefined()
      })

      it('rejects duplicates and missing records', () => {
        storage.agents.create({ agentId: 'user.reviewer', source: 'user', draft })
        expectStorageError(
          () => storage.agents.create({ agentId: 'user.reviewer', source: 'user' }),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.agents.saveDraft('missing', draft),
          StorageErrorCode.NotFound,
        )
        storage.agents.addVersion({ agentId: 'user.reviewer', version: 1, definition: draft })
        expectStorageError(
          () =>
            storage.agents.addVersion({ agentId: 'user.reviewer', version: 1, definition: draft }),
          StorageErrorCode.Conflict,
        )
        expect(storage.agents.version('missing', 1)).toBeUndefined()
        expect(storage.agents.version('user.reviewer', 2)).toBeUndefined()
        expectStorageError(() => storage.agents.clearDraft('missing'), StorageErrorCode.NotFound)
        expectStorageError(
          () => storage.agents.setArchived('missing', true),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.agents.addVersion({ agentId: 'missing', version: 1, definition: draft }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.agents.remove('missing'), StorageErrorCode.NotFound)
      })

      it('removes an agent together with its versions', () => {
        storage.agents.create({ agentId: 'user.reviewer', source: 'user', draft })
        storage.agents.addVersion({ agentId: 'user.reviewer', version: 1, definition: draft })
        storage.agents.remove('user.reviewer')
        expect(storage.agents.get('user.reviewer')).toBeUndefined()
        expect(storage.agents.versions('user.reviewer')).toEqual([])
      })
    })

    describe('agent teams', () => {
      const draft = {
        id: 'team.review',
        name: { 'zh-CN': '审查团队' },
        coordinator: 'builtin.coder',
        members: ['builtin.reviewer'],
        pattern: 'delegate',
      }

      it('creates a draft, publishes versions and keeps them ordered', () => {
        const created = storage.teams.create({ teamId: 'team.review', draft })
        expect(created.archived).toBe(false)
        expect(storage.teams.list()).toHaveLength(1)
        expect(storage.teams.get('team.review')?.draft).toEqual(draft)

        storage.teams.saveDraft('team.review', { ...draft, pattern: 'review-loop' })
        expect(storage.teams.get('team.review')?.draft).toEqual({
          ...draft,
          pattern: 'review-loop',
        })

        storage.teams.addVersion({
          teamId: 'team.review',
          version: 2,
          definition: { ...draft, version: 2 },
        })
        storage.teams.addVersion({
          teamId: 'team.review',
          version: 1,
          definition: { ...draft, version: 1 },
        })
        expect(storage.teams.versions('team.review').map((item) => item.version)).toEqual([1, 2])
        expect(storage.teams.version('team.review', 2)?.definition).toEqual({
          ...draft,
          version: 2,
        })

        expect(storage.teams.clearDraft('team.review').draft).toBeUndefined()
        expect(storage.teams.setArchived('team.review', true).archived).toBe(true)
        expect(storage.teams.setArchived('team.review', false).archived).toBe(false)

        const bare = storage.teams.create({ teamId: 'team.bare' })
        expect(bare.draft).toBeUndefined()
        expect(storage.teams.get('team.bare')?.draft).toBeUndefined()
      })

      it('rejects duplicates and missing records', () => {
        storage.teams.create({ teamId: 'team.review', draft })
        expectStorageError(
          () => storage.teams.create({ teamId: 'team.review' }),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.teams.saveDraft('missing', draft),
          StorageErrorCode.NotFound,
        )
        storage.teams.addVersion({ teamId: 'team.review', version: 1, definition: draft })
        expectStorageError(
          () => storage.teams.addVersion({ teamId: 'team.review', version: 1, definition: draft }),
          StorageErrorCode.Conflict,
        )
        expect(storage.teams.version('missing', 1)).toBeUndefined()
        expect(storage.teams.version('team.review', 2)).toBeUndefined()
        expectStorageError(() => storage.teams.clearDraft('missing'), StorageErrorCode.NotFound)
        expectStorageError(
          () => storage.teams.setArchived('missing', true),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.teams.addVersion({ teamId: 'missing', version: 1, definition: draft }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(() => storage.teams.remove('missing'), StorageErrorCode.NotFound)
      })

      it('removes a team together with its versions', () => {
        storage.teams.create({ teamId: 'team.review', draft })
        storage.teams.addVersion({ teamId: 'team.review', version: 1, definition: draft })
        storage.teams.remove('team.review')
        expect(storage.teams.get('team.review')).toBeUndefined()
        expect(storage.teams.versions('team.review')).toEqual([])
      })
    })

    describe('run snapshots', () => {
      const snapshot = (snapshotId: string, runId = 'run-1', extra: object = {}) => ({
        snapshotId,
        sessionId: 's1',
        runId,
        tokens: 12,
        data: {
          runId,
          agent: { id: 'builtin.coder', version: 1 },
          model: { providerId: 'fake', modelId: 'fake-1' },
          tokens: 12,
          systemPrompt: [],
          skills: [],
          tools: [],
          history: { messages: 0, tokens: 0, preview: [] },
        },
        ...extra,
      })

      it('stores snapshots, fills createdAt and returns copies', () => {
        seed()
        const added = storage.runSnapshots.add(
          snapshot('snap-1', 'run-1', { parentRunId: 'parent', turnId: 't1', stepId: 'st1' }),
        )
        expect(added).toMatchObject({
          snapshotId: 'snap-1',
          sessionId: 's1',
          runId: 'run-1',
          parentRunId: 'parent',
          turnId: 't1',
          stepId: 'st1',
          createdAt: 100,
          tokens: 12,
        })
        expect(storage.runSnapshots.list('run-1')).toEqual([added])
        ;(added.data as { runId: string }).runId = 'changed'
        expect((storage.runSnapshots.list('run-1')[0]!.data as { runId: string }).runId).toBe(
          'run-1',
        )
      })

      it('keeps the latest 20 per run and lists them oldest first', () => {
        seed()
        for (let i = 1; i <= 25; i += 1) {
          clock = 100 + i
          storage.runSnapshots.add(snapshot(`snap-${i}`))
        }
        const kept = storage.runSnapshots.list('run-1')
        expect(kept).toHaveLength(20)
        expect(kept.map((item) => item.snapshotId)).toEqual(
          Array.from({ length: 20 }, (_, index) => `snap-${index + 6}`),
        )
        expect(storage.runSnapshots.list('run-1', 3).map((item) => item.snapshotId)).toEqual([
          'snap-6',
          'snap-7',
          'snap-8',
        ])
        expect(storage.runSnapshots.list('run-1', 0)).toEqual([])
        expect(storage.runSnapshots.list('other')).toEqual([])
      })

      it('limits each run independently', () => {
        seed()
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '',
        })
        storage.runSnapshots.add(snapshot('a1', 'a'))
        storage.runSnapshots.add(snapshot('b1', 'b'))
        storage.runSnapshots.add(snapshot('a2', 'a'))
        expect(storage.runSnapshots.list('a').map((item) => item.snapshotId)).toEqual(['a1', 'a2'])
        expect(storage.runSnapshots.list('b').map((item) => item.snapshotId)).toEqual(['b1'])
      })

      it('rejects unknown sessions and duplicate ids', () => {
        seed()
        storage.runSnapshots.add(snapshot('snap-1'))
        expectStorageError(
          () => storage.runSnapshots.add(snapshot('snap-1')),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.runSnapshots.add({ ...snapshot('snap-2'), sessionId: 'missing' }),
          StorageErrorCode.NotFound,
        )
      })

      it('rolls back with transactions', () => {
        seed()
        expect(() =>
          storage.transaction(() => {
            storage.runSnapshots.add(snapshot('snap-1'))
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.runSnapshots.list('run-1')).toEqual([])
      })
    })

    describe('sessionViewSnapshots', () => {
      it('stores one snapshot per session and returns copies', () => {
        seed()
        const saved = storage.sessionViewSnapshots.save({
          sessionId: 's1',
          seq: 12,
          version: 1,
          payload: '{"lastSeq":12}',
        })
        expect(saved).toEqual({
          sessionId: 's1',
          seq: 12,
          version: 1,
          payload: '{"lastSeq":12}',
          createdAt: 100,
        })
        const got = storage.sessionViewSnapshots.get('s1')!
        ;(got as { payload: string }).payload = 'changed'
        expect(storage.sessionViewSnapshots.get('s1')!.payload).toBe('{"lastSeq":12}')
      })

      it('overwrites the previous snapshot for the same session', () => {
        seed()
        storage.sessionViewSnapshots.save({ sessionId: 's1', seq: 5, version: 1, payload: 'a' })
        clock = 200
        storage.sessionViewSnapshots.save({ sessionId: 's1', seq: 9, version: 1, payload: 'b' })
        expect(storage.sessionViewSnapshots.get('s1')).toMatchObject({
          seq: 9,
          payload: 'b',
          createdAt: 200,
        })
      })

      it('deletes snapshots and rejects unknown sessions', () => {
        seed()
        storage.sessionViewSnapshots.save({ sessionId: 's1', seq: 1, version: 1, payload: 'a' })
        storage.sessionViewSnapshots.delete('s1')
        expect(storage.sessionViewSnapshots.get('s1')).toBeUndefined()
        expect(() => storage.sessionViewSnapshots.delete('s1')).not.toThrow()
        expectStorageError(
          () =>
            storage.sessionViewSnapshots.save({
              sessionId: 'missing',
              seq: 1,
              version: 1,
              payload: 'a',
            }),
          StorageErrorCode.NotFound,
        )
      })

      it('is removed with the session and rolls back with transactions', () => {
        seed()
        storage.sessionViewSnapshots.save({ sessionId: 's1', seq: 1, version: 1, payload: 'a' })
        expect(() =>
          storage.transaction(() => {
            storage.sessionViewSnapshots.save({
              sessionId: 's1',
              seq: 2,
              version: 1,
              payload: 'b',
            })
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.sessionViewSnapshots.get('s1')!.seq).toBe(1)
        storage.sessions.remove('s1')
        expect(storage.sessionViewSnapshots.get('s1')).toBeUndefined()
      })
    })

    describe('session messages', () => {
      const createPeer = (): void => {
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '第二个会话',
        })
      }
      const message = (messageId: string, extra: object = {}) => ({
        messageId,
        fromSessionId: 's1',
        toSessionId: 's2',
        kind: 'request' as const,
        content: '请修复 src/a.ts 的测试',
        ...extra,
      })

      it('creates and reads messages', () => {
        seed()
        createPeer()
        const created = storage.messages.create(message('msg-1'))
        expect(created).toEqual({
          messageId: 'msg-1',
          fromSessionId: 's1',
          toSessionId: 's2',
          kind: 'request',
          content: '请修复 src/a.ts 的测试',
          status: 'unread',
          createdAt: 100,
        })
        expect(storage.messages.get('msg-1')).toEqual(created)
        expect(storage.messages.get('missing')).toBeUndefined()
      })

      it('keeps optional reply/title and returns copies', () => {
        seed()
        createPeer()
        const created = storage.messages.create(
          message('msg-2', { replyToMessageId: 'msg-1', title: '修复测试' }),
        )
        expect(created).toMatchObject({ replyToMessageId: 'msg-1', title: '修复测试' })
        ;(created as { content: string }).content = 'tampered'
        expect(storage.messages.get('msg-2')?.content).toBe('请修复 src/a.ts 的测试')
      })

      it('rejects missing sessions and duplicate ids', () => {
        seed()
        createPeer()
        storage.messages.create(message('msg-1'))
        expectStorageError(
          () => storage.messages.create(message('msg-1')),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.messages.create(message('msg-2', { fromSessionId: 'missing' })),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.messages.create(message('msg-3', { toSessionId: 'missing' })),
          StorageErrorCode.NotFound,
        )
      })

      it('stores system messages without a sender session (ADR-0067 conflict reports)', () => {
        seed()
        createPeer()
        const created = storage.messages.create({
          messageId: 'sys-1',
          toSessionId: 's2',
          kind: 'request',
          title: '合并冲突',
          content: '请重新编辑',
        })
        expect(created).toEqual({
          messageId: 'sys-1',
          toSessionId: 's2',
          kind: 'request',
          title: '合并冲突',
          content: '请重新编辑',
          status: 'unread',
          createdAt: 100,
        })
        expect(storage.messages.get('sys-1')).toEqual(created)
        expect(storage.messages.listInbox('s2').map((item) => item.messageId)).toEqual(['sys-1'])
        expect(storage.messages.listSent('s1')).toEqual([])
        expect(storage.messages.markRead('sys-1').status).toBe('read')
      })

      it('lists inbox oldest first and sent newest first', () => {
        seed()
        createPeer()
        storage.messages.create(message('a'))
        clock = 200
        storage.messages.create(message('b'))
        expect(storage.messages.listInbox('s2').map((item) => item.messageId)).toEqual(['a', 'b'])
        expect(storage.messages.listSent('s1').map((item) => item.messageId)).toEqual(['b', 'a'])
        expect(storage.messages.listInbox('s1')).toEqual([])
        expect(storage.messages.listSent('s2')).toEqual([])
      })

      it('breaks inbox and sent ties by message id', () => {
        seed()
        createPeer()
        storage.messages.create(message('a'))
        storage.messages.create(message('b'))
        expect(storage.messages.listInbox('s2').map((item) => item.messageId)).toEqual(['a', 'b'])
        expect(storage.messages.listSent('s1').map((item) => item.messageId)).toEqual(['b', 'a'])
      })

      it('filters inbox and sent by status and respects the limit', () => {
        seed()
        createPeer()
        storage.messages.create(message('a'))
        clock = 200
        storage.messages.create(message('b'))
        storage.messages.markRead('a')
        expect(
          storage.messages.listInbox('s2', { status: 'read' }).map((item) => item.messageId),
        ).toEqual(['a'])
        expect(
          storage.messages.listInbox('s2', { status: 'unread' }).map((item) => item.messageId),
        ).toEqual(['b'])
        expect(storage.messages.listSent('s1', { limit: 1 }).map((item) => item.messageId)).toEqual(
          ['b'],
        )
        expect(
          storage.messages.listSent('s1', { status: 'read' }).map((item) => item.messageId),
        ).toEqual(['a'])
        expect(
          storage.messages.listSent('s1', { status: 'unread' }).map((item) => item.messageId),
        ).toEqual(['b'])
        expect(storage.messages.listInbox('s2', { limit: 0 })).toEqual([])
        expect(storage.messages.listSent('s1', { limit: 0 })).toEqual([])
      })

      it('marks messages read once and rejects unknown ids', () => {
        seed()
        createPeer()
        storage.messages.create(message('a'))
        clock = 200
        const read = storage.messages.markRead('a')
        expect(read).toMatchObject({ status: 'read', readAt: 200 })
        // 重复标记不改变 readAt。
        clock = 300
        expect(storage.messages.markRead('a')).toMatchObject({ status: 'read', readAt: 200 })
        expectStorageError(() => storage.messages.markRead('missing'), StorageErrorCode.NotFound)
      })

      it('drops messages addressed to or sent by a deleted session', () => {
        seed()
        createPeer()
        storage.messages.create(message('inbox'))
        storage.messages.create(message('outbox', { fromSessionId: 's2', toSessionId: 's1' }))
        storage.sessions.remove('s2')
        expect(storage.messages.get('inbox')).toBeUndefined()
        expect(storage.messages.get('outbox')).toBeUndefined()
      })
    })

    describe('changeSets', () => {
      const changeSet = (changeSetId: string, extra: object = {}) => ({
        changeSetId,
        sessionId: 's1',
        runId: 'run-child',
        parentRunId: 'run-parent',
        baseCommit: 'a'.repeat(40),
        baseCreatedAt: 90,
        gitDir: '/data/checkpoints/p1.git',
        workspacePath: '/data/worktrees/s1/run-child',
        ...extra,
      })

      it('creates and reads change sets', () => {
        seed()
        const created = storage.changeSets.create(changeSet('cs-1'))
        expect(created).toEqual({
          changeSetId: 'cs-1',
          sessionId: 's1',
          runId: 'run-child',
          parentRunId: 'run-parent',
          baseCommit: 'a'.repeat(40),
          baseCreatedAt: 90,
          gitDir: '/data/checkpoints/p1.git',
          workspacePath: '/data/worktrees/s1/run-child',
          status: 'pending',
          createdAt: 100,
        })
        expect(storage.changeSets.get('cs-1')).toEqual(created)
        expect(storage.changeSets.get('missing')).toBeUndefined()
      })

      it('omits the baseline time for old records', () => {
        seed()
        const created = storage.changeSets.create({
          changeSetId: 'cs-old',
          sessionId: 's1',
          runId: 'run-child',
          baseCommit: 'a'.repeat(40),
          gitDir: '/data/checkpoints/p1.git',
          workspacePath: '/data/worktrees/s1/run-child',
        })
        expect(created).not.toHaveProperty('baseCreatedAt')
      })

      it('lists change sets of a session oldest first', () => {
        seed()
        storage.sessions.create({
          sessionId: 's2',
          projectId: 'p1',
          workspacePath: '/work/demo',
          title: '',
        })
        storage.changeSets.create(changeSet('cs-1'))
        clock = 200
        storage.changeSets.create(changeSet('cs-2'))
        expect(storage.changeSets.listBySession('s1').map((item) => item.changeSetId)).toEqual([
          'cs-1',
          'cs-2',
        ])
        expect(storage.changeSets.listBySession('s2')).toEqual([])
      })

      it('updates status, checkpoint and mergedAt', () => {
        seed()
        storage.changeSets.create(changeSet('cs-1'))
        const withCheckpoint = storage.changeSets.setCheckpointCommit('cs-1', 'b'.repeat(40))
        expect(withCheckpoint.checkpointCommit).toBe('b'.repeat(40))
        clock = 300
        const applied = storage.changeSets.setStatus('cs-1', 'applied')
        expect(applied.status).toBe('applied')
        expect(applied.mergedAt).toBe(300)
        expect(applied.checkpointCommit).toBe('b'.repeat(40))
        const rejected = storage.changeSets.setStatus('cs-1', 'rejected')
        expect(rejected.status).toBe('rejected')
        expect(rejected.mergedAt).toBe(300)
      })

      it('rejects unknown sessions, duplicate ids and unknown change sets', () => {
        seed()
        storage.changeSets.create(changeSet('cs-1'))
        expectStorageError(
          () => storage.changeSets.create(changeSet('cs-1')),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.changeSets.create(changeSet('cs-2', { sessionId: 'missing' })),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.changeSets.setStatus('missing', 'applied'),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.changeSets.setCheckpointCommit('missing', 'b'.repeat(40)),
          StorageErrorCode.NotFound,
        )
      })

      it('stores files with their metadata and lists them by path', () => {
        seed()
        storage.changeSets.create(changeSet('cs-1'))
        const file = storage.changeSets.addFile({
          changeSetId: 'cs-1',
          path: 'src/a.ts',
          kind: 'modified',
          added: 3,
          removed: 1,
          patch: '@@ -1 +1 @@',
          binary: false,
          large: false,
          baseHash: 'h1',
          contentHash: 'h2',
        })
        expect(file).toEqual({
          changeSetId: 'cs-1',
          path: 'src/a.ts',
          status: 'pending',
          kind: 'modified',
          added: 3,
          removed: 1,
          patch: '@@ -1 +1 @@',
          binary: false,
          large: false,
          baseHash: 'h1',
          contentHash: 'h2',
        })
        storage.changeSets.addFile({
          changeSetId: 'cs-1',
          path: 'src/b.ts',
          kind: 'added',
          added: 1,
          removed: 0,
          binary: true,
          large: false,
          contentHash: 'h3',
        })
        expect(storage.changeSets.listFiles('cs-1').map((item) => item.path)).toEqual([
          'src/a.ts',
          'src/b.ts',
        ])
        expect(storage.changeSets.listFiles('cs-1')[1]).not.toHaveProperty('baseHash')
        storage.changeSets.addFile({
          changeSetId: 'cs-1',
          path: 'src/large.bin',
          kind: 'added',
          added: 0,
          removed: 0,
          binary: true,
          large: true,
        })
        expect(storage.changeSets.listFiles('cs-1')[2]).toMatchObject({ large: true, binary: true })
      })

      it('rejects duplicate files and unknown change sets', () => {
        seed()
        storage.changeSets.create(changeSet('cs-1'))
        storage.changeSets.addFile({
          changeSetId: 'cs-1',
          path: 'src/a.ts',
          kind: 'added',
          added: 1,
          removed: 0,
          binary: false,
          large: false,
          contentHash: 'h1',
        })
        expectStorageError(
          () =>
            storage.changeSets.addFile({
              changeSetId: 'cs-1',
              path: 'src/a.ts',
              kind: 'added',
              added: 1,
              removed: 0,
              binary: false,
              large: false,
              contentHash: 'h2',
            }),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () =>
            storage.changeSets.addFile({
              changeSetId: 'missing',
              path: 'src/a.ts',
              kind: 'added',
              added: 1,
              removed: 0,
              binary: false,
              large: false,
              contentHash: 'h2',
            }),
          StorageErrorCode.NotFound,
        )
      })

      it('updates the status of one file', () => {
        seed()
        storage.changeSets.create(changeSet('cs-1'))
        storage.changeSets.addFile({
          changeSetId: 'cs-1',
          path: 'src/a.ts',
          kind: 'added',
          added: 1,
          removed: 0,
          binary: false,
          large: false,
          contentHash: 'h1',
        })
        const updated = storage.changeSets.setFileStatus('cs-1', 'src/a.ts', 'accepted')
        expect(updated.status).toBe('accepted')
        expect(storage.changeSets.listFiles('cs-1')[0]!.status).toBe('accepted')
        expectStorageError(
          () => storage.changeSets.setFileStatus('cs-1', 'missing.ts', 'accepted'),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.changeSets.setFileStatus('missing', 'src/a.ts', 'accepted'),
          StorageErrorCode.NotFound,
        )
      })
    })

    describe('transaction', () => {
      it('commits all writes and returns the result', () => {
        const result = storage.transaction(() => {
          seed()
          storage.events.append([userEvent('s1', 1)])
          return 'done'
        })
        expect(result).toBe('done')
        expect(storage.events.maxSeq('s1')).toBe(1)
      })

      it('rolls back every store when fn throws', () => {
        storage.projects.create({ projectId: 'p0', name: 'Kept', path: '/kept' })
        const failure = new Error('boom')
        expect(() =>
          storage.transaction(() => {
            seed()
            storage.events.append([userEvent('s1', 1)])
            throw failure
          }),
        ).toThrow(failure)
        expect(storage.projects.list().map((p) => p.projectId)).toEqual(['p0'])
        expect(storage.sessions.get('s1')).toBeUndefined()
        expect(storage.events.maxSeq('s1')).toBe(0)
      })

      it('keeps agent and team versions and change-set files when a transaction fails', () => {
        seed()
        storage.agents.create({ agentId: 'a1', source: 'user' })
        storage.agents.addVersion({
          agentId: 'a1',
          version: 1,
          definition: { id: 'a1', name: { 'zh-CN': 'A' }, instructions: 'x' },
        })
        storage.teams.create({ teamId: 't1' })
        storage.teams.addVersion({
          teamId: 't1',
          version: 1,
          definition: {
            id: 't1',
            name: { 'zh-CN': 'T' },
            coordinator: 'builtin.coder',
            members: [],
            pattern: 'delegate',
          },
        })
        storage.changeSets.create({
          changeSetId: 'cs-1',
          sessionId: 's1',
          runId: 'r1',
          baseCommit: 'base',
          gitDir: '/repo/.git',
          workspacePath: '/work/isolated',
        })
        storage.changeSets.addFile({
          changeSetId: 'cs-1',
          path: 'a.ts',
          kind: 'added',
          added: 1,
          removed: 0,
          binary: false,
          large: false,
        })
        expect(() =>
          storage.transaction(() => {
            throw new Error('boom')
          }),
        ).toThrow('boom')
        expect(storage.agents.versions('a1')).toHaveLength(1)
        expect(storage.teams.versions('t1')).toHaveLength(1)
        expect(storage.changeSets.listFiles('cs-1')).toHaveLength(1)
      })

      it('rolls back only the inner part of a nested transaction', () => {
        seed()
        storage.transaction(() => {
          storage.events.append([userEvent('s1', 1)])
          expect(() =>
            storage.transaction(() => {
              storage.events.append([userEvent('s1', 2)])
              throw new Error('inner')
            }),
          ).toThrow('inner')
          storage.sessions.rename('s1', 'after')
        })
        expect(storage.events.maxSeq('s1')).toBe(1)
        expect(storage.sessions.get('s1')?.title).toBe('after')
      })
    })

    describe('scheduled tasks', () => {
      const task = (taskId: string, extra: Record<string, unknown> = {}) => ({
        taskId,
        title: `任务 ${taskId}`,
        projectPath: '/work/demo',
        prompt: '整理提交',
        permissionMode: 'read-only' as const,
        spec: { kind: 'cron' as const, expression: '0 9 * * *' },
        enabled: true,
        nextRunAt: 1_000,
        ...extra,
      })

      it('creates, lists and reads tasks', () => {
        const created = storage.scheduledTasks.create(task('t1'))
        expect(created).toMatchObject({ taskId: 't1', enabled: true, runCount: 0 })
        expect(storage.scheduledTasks.get('t1')).toEqual(created)
        expect(storage.scheduledTasks.list().map((item) => item.taskId)).toEqual(['t1'])

        const isolated = storage.scheduledTasks.create(task('t2', { worktree: true }))
        expect(isolated.worktree).toBe(true)
        expect(storage.scheduledTasks.update('t2', { worktree: false }).worktree).toBeUndefined()
      })

      it('orders nextDue by next_run_at and ignores disabled tasks', () => {
        storage.scheduledTasks.create(task('late', { nextRunAt: 500 }))
        storage.scheduledTasks.create(task('soon', { nextRunAt: 200 }))
        storage.scheduledTasks.create(task('off', { enabled: false, nextRunAt: 100 }))
        expect(storage.scheduledTasks.nextDue()?.taskId).toBe('soon')
      })

      it('updates and clears optional fields', () => {
        storage.scheduledTasks.create(
          task('t1', {
            agent: { id: 'a1', version: 1 },
            model: { providerId: 'p1', modelId: 'm1' },
          }),
        )
        const updated = storage.scheduledTasks.update('t1', {
          title: '新标题',
          agent: null,
          model: null,
          spec: { kind: 'once', at: 9_000 },
          nextRunAt: null,
          enabled: false,
          lastRunAt: 50,
          lastStatus: 'completed',
          lastSessionId: 's1',
          runCount: 2,
        })
        expect(updated).toMatchObject({
          title: '新标题',
          spec: { kind: 'once', at: 9_000 },
          enabled: false,
          lastRunAt: 50,
          lastStatus: 'completed',
          lastSessionId: 's1',
          runCount: 2,
        })
        expect(updated.agent).toBeUndefined()
        expect(updated.model).toBeUndefined()
        expect(updated.nextRunAt).toBeUndefined()
      })

      it('rejects duplicate ids and missing tasks', () => {
        storage.scheduledTasks.create(task('t1'))
        expectStorageError(
          () => storage.scheduledTasks.create(task('t1')),
          StorageErrorCode.Conflict,
        )
        expectStorageError(
          () => storage.scheduledTasks.update('missing', { title: 'x' }),
          StorageErrorCode.NotFound,
        )
        expectStorageError(
          () => storage.scheduledTasks.remove('missing'),
          StorageErrorCode.NotFound,
        )
      })

      it('persists runs and updates their status', () => {
        storage.scheduledTasks.create(task('t1'))
        const run = storage.scheduledTasks.runs.create({
          runId: 'r1',
          taskId: 't1',
          scheduledFor: 1_000,
          sessionId: 's1',
          status: 'running',
        })
        expect(run).toMatchObject({ runId: 'r1', status: 'running', startedAt: 100 })
        expect(storage.scheduledTasks.runs.countRunning()).toBe(1)
        expect(storage.scheduledTasks.runs.activeForTask('t1')?.runId).toBe('r1')
        const done = storage.scheduledTasks.runs.update('r1', {
          status: 'completed',
          finishedAt: 200,
        })
        expect(done).toMatchObject({ status: 'completed', finishedAt: 200 })
        expect(storage.scheduledTasks.runs.countRunning()).toBe(0)
        expect(storage.scheduledTasks.runs.list('t1').map((item) => item.runId)).toEqual(['r1'])

        // 没有 sessionId 的运行，且只改状态：保留原有的说明与开始时间，不补 finishedAt。
        storage.scheduledTasks.runs.create({
          runId: 'r2',
          taskId: 't1',
          scheduledFor: 1_000,
          status: 'running',
        })
        const patched = storage.scheduledTasks.runs.update('r2', { status: 'failed' })
        expect(patched).toMatchObject({ runId: 'r2', status: 'failed', startedAt: 100 })
        expect(patched.sessionId).toBeUndefined()
        expect(patched.finishedAt).toBeUndefined()
      })

      it('removes runs with the task and interrupts running runs', () => {
        storage.scheduledTasks.create(task('t1'))
        storage.scheduledTasks.runs.create({
          runId: 'r1',
          taskId: 't1',
          scheduledFor: 1,
          status: 'running',
        })
        expect(storage.scheduledTasks.runs.interruptRunning()).toBe(1)
        expect(storage.scheduledTasks.runs.get('r1')).toMatchObject({
          status: 'error',
          detail: 'interrupted',
        })
        storage.scheduledTasks.remove('t1')
        expect(storage.scheduledTasks.get('t1')).toBeUndefined()
        expect(storage.scheduledTasks.runs.get('r1')).toBeUndefined()
      })

      it('updates agent, model and cron schedule without clearing other fields', () => {
        storage.scheduledTasks.create(task('t1'))
        const updated = storage.scheduledTasks.update('t1', {
          agent: { id: 'a1', version: 1 },
          model: { providerId: 'p1', modelId: 'm1' },
          spec: { kind: 'cron', expression: '0 10 * * *' },
          nextRunAt: 2_000,
          enabled: true,
        })
        expect(updated).toMatchObject({
          title: '任务 t1',
          agent: { id: 'a1', version: 1 },
          model: { providerId: 'p1', modelId: 'm1' },
          spec: { kind: 'cron', expression: '0 10 * * *' },
          nextRunAt: 2_000,
          enabled: true,
        })
      })

      it('updates run session, detail and clears detail', () => {
        storage.scheduledTasks.create(task('t1'))
        storage.scheduledTasks.runs.create({
          runId: 'r1',
          taskId: 't1',
          scheduledFor: 1,
          status: 'running',
        })
        const updated = storage.scheduledTasks.runs.update('r1', {
          status: 'failed',
          detail: 'boom',
          sessionId: 's2',
          finishedAt: 200,
        })
        expect(updated).toMatchObject({
          status: 'failed',
          detail: 'boom',
          sessionId: 's2',
          finishedAt: 200,
        })
        const cleared = storage.scheduledTasks.runs.update('r1', { detail: null })
        expect(cleared.detail).toBeUndefined()
        expect(cleared.status).toBe('failed')
      })

      it('handles missing runs, empty limits and no active run', () => {
        expect(storage.scheduledTasks.nextDue()).toBeUndefined()
        storage.scheduledTasks.create(task('t1'))
        expectStorageError(
          () => storage.scheduledTasks.runs.update('missing', { status: 'completed' }),
          StorageErrorCode.NotFound,
        )
        expect(storage.scheduledTasks.runs.list('t1', 0)).toEqual([])
        expect(storage.scheduledTasks.runs.activeForTask('t1')).toBeUndefined()
      })

      it('removes only the deleted task runs', () => {
        storage.scheduledTasks.create(task('t1'))
        storage.scheduledTasks.create(task('t2'))
        storage.scheduledTasks.runs.create({
          runId: 'r1',
          taskId: 't1',
          scheduledFor: 1,
          status: 'completed',
        })
        storage.scheduledTasks.runs.create({
          runId: 'r2',
          taskId: 't2',
          scheduledFor: 2,
          status: 'completed',
        })
        storage.scheduledTasks.remove('t1')
        expect(storage.scheduledTasks.runs.get('r1')).toBeUndefined()
        expect(storage.scheduledTasks.runs.get('r2')?.taskId).toBe('t2')
      })

      it('interrupts only running runs', () => {
        storage.scheduledTasks.create(task('t1'))
        storage.scheduledTasks.runs.create({
          runId: 'done',
          taskId: 't1',
          scheduledFor: 1,
          status: 'completed',
        })
        storage.scheduledTasks.runs.create({
          runId: 'active',
          taskId: 't1',
          scheduledFor: 2,
          status: 'running',
        })
        expect(storage.scheduledTasks.runs.interruptRunning()).toBe(1)
        expect(storage.scheduledTasks.runs.get('done')?.status).toBe('completed')
        expect(storage.scheduledTasks.runs.get('active')?.status).toBe('error')
      })

      it('creates disabled tasks without next run and updates only provided fields', () => {
        const created = storage.scheduledTasks.create(
          task('t1', { enabled: false, nextRunAt: undefined }),
        )
        expect(created.nextRunAt).toBeUndefined()
        const updated = storage.scheduledTasks.update('t1', { title: '只改标题' })
        expect(updated.title).toBe('只改标题')
        expect(updated.agent).toBeUndefined()
        expect(updated.model).toBeUndefined()
        expect(updated.nextRunAt).toBeUndefined()
        expect(updated.enabled).toBe(false)
      })

      it('keeps run fields when only some fields are updated', () => {
        storage.scheduledTasks.create(task('t1'))
        const run = storage.scheduledTasks.runs.create({
          runId: 'r1',
          taskId: 't1',
          scheduledFor: 1,
          sessionId: 's1',
          status: 'completed',
          detail: 'done',
          finishedAt: 300,
        })
        expect(run.finishedAt).toBe(300)
        const updated = storage.scheduledTasks.runs.update('r1', { detail: 'changed' })
        expect(updated).toMatchObject({
          status: 'completed',
          sessionId: 's1',
          detail: 'changed',
          finishedAt: 300,
        })
      })

      it('rejects runs for missing tasks and duplicate run ids', () => {
        expectStorageError(
          () =>
            storage.scheduledTasks.runs.create({
              runId: 'r1',
              taskId: 'missing',
              scheduledFor: 1,
              status: 'running',
            }),
          StorageErrorCode.NotFound,
        )
        storage.scheduledTasks.create(task('t1'))
        storage.scheduledTasks.runs.create({
          runId: 'r1',
          taskId: 't1',
          scheduledFor: 1,
          status: 'running',
        })
        expectStorageError(
          () =>
            storage.scheduledTasks.runs.create({
              runId: 'r1',
              taskId: 't1',
              scheduledFor: 2,
              status: 'skipped',
            }),
          StorageErrorCode.Conflict,
        )
      })
    })
  })
}
