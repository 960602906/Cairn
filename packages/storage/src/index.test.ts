import { expect, it } from 'vitest'
import * as storage from './index.js'

it('exports the public API', () => {
  expect(storage.createMemoryStorage).toBeTypeOf('function')
  expect(storage.StorageError).toBeTypeOf('function')
  expect(storage.migrateDatabase).toBeTypeOf('function')
  expect(storage.openSqliteStorage).toBeTypeOf('function')
  expect(storage.MIGRATIONS.map((m) => m.name)).toEqual([
    'init',
    'providers',
    'provider_compat',
    'file_changes',
    'permission_rules',
    'project_settings',
    'skill_prefs',
    'project_skills_default',
    'mcp',
    'agents',
    'run-snapshots',
    'change-sets',
    'change-set-baseline-time',
    'session-kind',
    'background-commands',
    'project-pinning',
    'session-thinking-level',
    'memory-entries',
    'agent-teams',
    'trial-team',
    'provider-catalog',
    'auto-fix',
    'auto-fix-session-index',
    'auto-fix-last-comment',
    'session-pinning',
    'session-search',
    'auto-fix-git-base',
    'scheduled-tasks',
    'events-session-type-index',
    'memory-completion',
    'memory-search',
    'auto-fix-user-state',
    'auto-fix-post-merge',
    'remove-auto-fix',
    'scheduled-sessions-normal',
    'session-view-snapshots',
    'memory-proposals',
    'scheduled-task-worktree',
    'session-list-heads',
    'memory-vectors',
    'session-messages',
    'session-auto-handle-inbox',
    'session-message-system-sender',
    'project-trust',
    'session-workspace-reclaimed',
    'project-folders',
    'project-hook-trust',
    'project-worktree-script-trust',
    'session-fork-lineage',
    'plugin-bundles',
    'notification-channels',
  ])
  expect(storage.StorageErrorCode.SeqConflict).toBe('storage.seq_conflict')
  const error = new storage.StorageError(storage.StorageErrorCode.NotFound)
  expect(error.params).toEqual({})
  expect(error.message).toBe('storage.not_found {}')
})
