import { describe, expect, it, vi } from 'vitest'
import { applyHostInitFolders } from '../../agent-host/host-init-folders.js'
import { createHostCheckpointsForInit } from '../../agent-host/host-checkpoint-init.js'
import { isFolderCwd, sameCommandCwd } from './command-cwd.js'

describe('secondary folder wiring helpers', () => {
  it('compares command cwd on both platforms and matches mounted folders', () => {
    expect(sameCommandCwd('/work/a', '/work/a')).toBe(true)
    expect(sameCommandCwd('/work/a', '/work/b')).toBe(false)
    const original = process.platform
    Object.defineProperty(process, 'platform', { value: 'win32' })
    try {
      expect(sameCommandCwd('C:/Work/A', 'c:/work/a')).toBe(true)
    } finally {
      Object.defineProperty(process, 'platform', { value: original })
    }
    expect(isFolderCwd([{ path: '/work/folder' }], '/work/folder/sub')).toBe(false)
    expect(isFolderCwd([{ path: '/work/folder' }], '/work/folder')).toBe(true)
    expect(isFolderCwd([], '/work/folder')).toBe(false)
  })

  it('applies host.init folder state and maps checkpoint locations', () => {
    const setSecondaryRoots = vi.fn()
    const setSecondaryCheckpoints = vi.fn()
    applyHostInitFolders(
      { setSecondaryRoots, setSecondaryCheckpoints },
      {
        secondaryRoots: ['/work/extra'],
        checkpoints: {
          secondary: [{ path: '/work/extra', gitDir: '/data/extra.git', ref: 'refs/cairn/s1' }],
        },
      },
    )
    expect(setSecondaryRoots).toHaveBeenCalledWith(['/work/extra'])
    expect(setSecondaryCheckpoints).toHaveBeenCalledWith([
      { path: '/work/extra', gitDir: '/data/extra.git', ref: 'refs/cairn/s1' },
    ])
    applyHostInitFolders({}, {})
    const roots = vi.fn()
    const checkpoints = vi.fn()
    applyHostInitFolders({ setSecondaryRoots: roots, setSecondaryCheckpoints: checkpoints }, {})
    expect(roots).toHaveBeenCalledWith([])
    expect(checkpoints).toHaveBeenCalledWith([])
  })

  it('wires secondary checkpoints with and without git and error callbacks', async () => {
    const open = vi.fn(async () => ({
      head: () => 'cp0',
      checkpoint: vi.fn(async () => ({
        commit: 'cp0',
        skippedLarge: [],
        nestedRepos: [],
        warnings: '',
      })),
    }))
    expect(createHostCheckpointsForInit({ init: { workspacePath: '/w' } })).toBeUndefined()
    const base = { workspacePath: '/w', checkpoints: { gitDir: '/g', ref: 'refs/cairn/s1' } }
    const plain = createHostCheckpointsForInit({ init: base, openCheckpoints: open as never })
    await expect(plain?.available()).resolves.toBe(true)
    const onError = vi.fn()
    const withGit = createHostCheckpointsForInit({
      init: { ...base, git: { binary: 'git' } },
      openCheckpoints: open as never,
      onError,
    })
    await expect(withGit?.available()).resolves.toBe(true)
    const withEnv = createHostCheckpointsForInit({
      init: { ...base, git: { binary: 'git', env: { GIT_TRACE: '1' } } },
      openCheckpoints: open as never,
    })
    await expect(withEnv?.available()).resolves.toBe(true)
  })
})
