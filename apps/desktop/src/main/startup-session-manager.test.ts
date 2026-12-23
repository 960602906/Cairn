import { describe, expect, it, vi } from 'vitest'
import { BrowserWindow, dialog } from 'electron'
import { createMemoryStorage } from '@cairn/storage'
import { createStartupSessionManager } from './startup-session-manager.js'
import { createSessionManager } from './services/session-manager.js'
import type * as SessionManagerModule from './services/session-manager.js'

vi.mock('electron', () => ({
  app: { getPath: () => '/downloads' },
  dialog: {
    showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: '/downloads/plan.md' })),
  },
  BrowserWindow: {
    getFocusedWindow: vi.fn(() => undefined),
    getAllWindows: vi.fn(() => []),
  },
}))

vi.mock('./services/session-manager.js', async (importOriginal) => {
  const actual = await importOriginal<typeof SessionManagerModule>()
  return { ...actual, createSessionManager: vi.fn(actual.createSessionManager) }
})

describe('createStartupSessionManager', () => {
  const base = () => {
    const storage = createMemoryStorage()
    storage.projects.create({ projectId: 'p1', name: 'P', path: '/work' })
    storage.sessions.create({
      sessionId: 's1',
      projectId: 'p1',
      workspacePath: '/work',
      title: 'Session',
      model: { providerId: 'deepseek', modelId: 'flash' },
    })
    const settings = {
      get: () => ({
        defaultModel: { providerId: 'deepseek', modelId: 'default' },
        locale: 'zh-CN',
      }),
      hasModel: () => true,
      hostModelConfig: () => ({
        profile: { contextWindow: 200_000, maxOutputTokens: 8_192 },
      }),
    }
    const goals = { forget: vi.fn() }
    const artifacts = {
      removeSessionArtifacts: vi.fn(),
      exportPlanSnapshot: vi.fn(() => ({ path: '/p', size: 1, sha256: 'x' })),
    }
    const terminalService = { disposeSession: vi.fn() }
    const worktreeWiring = {
      deleteSessionWorkspace: vi.fn(async () => {}),
      createIsolatedWorkspace: vi.fn(async () => '/work'),
    }
    const compaction = { summarize: vi.fn(async () => 'summary') }
    const onError = vi.fn()
    return {
      storage,
      settings,
      changes: { isReverting: () => false },
      checkpoints: { isRestoring: () => false },
      goals,
      artifacts,
      terminalService,
      worktreeWiring,
      compaction,
      onError,
      events: { subscribe: vi.fn(() => () => {}) },
      supervisor: { startHost: vi.fn() },
      readBlob: vi.fn(),
      runDefaults: {
        agent: { id: 'default', version: 1 },
        model: { providerId: 'fake', modelId: 'fake' },
        mode: 'interactive' as const,
        limits: {},
      },
      resolveAgent: vi.fn(),
      resolveSessionAgent: vi.fn(),
      resolveTeam: vi.fn(),
      resolveTeamAgent: vi.fn(),
    }
  }

  it('forwards session lifecycle, compaction, locale, and context budget wiring', async () => {
    const input = base()
    createStartupSessionManager(input as never)
    const opts = vi.mocked(createSessionManager).mock.calls.at(-1)![0]
    expect(opts.isLocked?.('s1')).toBe(false)
    input.checkpoints = { isRestoring: () => true }
    expect(opts.isLocked?.('s1')).toBe(true)
    opts.onSessionDeleted?.('s1')
    expect(input.goals.forget).toHaveBeenCalledWith('s1')
    expect(input.artifacts.removeSessionArtifacts).toHaveBeenCalledWith('s1')
    expect(input.terminalService.disposeSession).toHaveBeenCalledWith('s1')
    expect(input.worktreeWiring.deleteSessionWorkspace).toHaveBeenCalledWith('s1')
    const budget = opts.contextBudget?.('s1')
    expect(budget).toEqual({
      contextWindow: 200_000,
      maxOutputTokens: 8_192,
      overheadTokens: 0,
    })
    expect(opts.transcriptLocale?.()).toBe('zh-CN')
    input.settings.get = () => ({ defaultModel: undefined, locale: 'en-US' }) as never
    expect(opts.transcriptLocale?.()).toBe('en-US')
    expect(await opts.summarize?.('s1', 'transcript')).toBe('summary')
    const exported = opts.exportPlanSnapshot?.('s1', { v: 1, title: 'Plan' } as never)
    expect(exported).toEqual({ path: '/p', size: 1, sha256: 'x' })
  })

  it('uses save dialog paths and default context budget when model config is missing', async () => {
    const input = base()
    input.storage.sessions.remove('s1')
    input.storage.sessions.create({
      sessionId: 's2',
      projectId: 'p1',
      workspacePath: '/work',
      title: 'No model',
    })
    input.settings.hostModelConfig = (() => undefined) as never
    createStartupSessionManager(input as never)
    const opts = vi.mocked(createSessionManager).mock.calls.at(-1)![0]
    expect(opts.contextBudget?.('s2')).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      overheadTokens: 0,
    })
    const path = await opts.showSaveDialog?.('plan.md')
    expect(path).toBe('/downloads/plan.md')
  })

  it('does not load host model config when the session and defaults have no model', () => {
    const input = base()
    input.storage.sessions.remove('s1')
    input.storage.sessions.create({
      sessionId: 's3',
      projectId: 'p1',
      workspacePath: '/work',
      title: 'No model',
    })
    const hostModelConfig = vi.fn()
    input.settings.get = () => ({ locale: 'zh-CN' }) as never
    input.settings.hostModelConfig = hostModelConfig
    createStartupSessionManager(input as never)
    const opts = vi.mocked(createSessionManager).mock.calls.at(-1)![0]
    expect(opts.contextBudget?.('s3')).toEqual({
      contextWindow: 128_000,
      maxOutputTokens: 4_096,
      overheadTokens: 0,
    })
    expect(hostModelConfig).not.toHaveBeenCalled()
  })

  it('shows save dialog on the focused window and returns undefined when canceled', async () => {
    const input = base()
    vi.mocked(BrowserWindow.getFocusedWindow).mockReturnValueOnce({ id: 1 } as never)
    vi.mocked(dialog.showSaveDialog).mockResolvedValueOnce({ canceled: true } as never)
    createStartupSessionManager(input as never)
    const opts = vi.mocked(createSessionManager).mock.calls.at(-1)![0]
    expect(await opts.showSaveDialog?.('export.md')).toBeUndefined()
    expect(dialog.showSaveDialog).toHaveBeenCalledWith(
      { id: 1 },
      expect.objectContaining({ defaultPath: expect.stringContaining('export.md') }),
    )
  })
})
