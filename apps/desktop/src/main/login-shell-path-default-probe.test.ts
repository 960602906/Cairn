import { beforeEach, describe, expect, it, vi } from 'vitest'

const { execFileSyncMock } = vi.hoisted(() => ({
  execFileSyncMock: vi.fn(),
}))

vi.mock('node:child_process', async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>
  return { ...actual, execFileSync: execFileSyncMock }
})

import { ensureLoginShellPath } from './login-shell-path.js'

describe('ensureLoginShellPath default probe', () => {
  beforeEach(() => {
    execFileSyncMock.mockReset()
  })

  it('parses the last PATH= line from login shell output', () => {
    execFileSyncMock.mockReturnValue(
      'oh-my-zsh\nPATH=/opt/homebrew/bin:/usr/bin\nPATH=/final/bin:/usr/bin\n',
    )
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' }
    expect(ensureLoginShellPath({ env, platform: 'darwin', exists: () => true })).toBe(
      '/final/bin:/usr/bin:/bin',
    )
    expect(execFileSyncMock).toHaveBeenCalledWith(
      '/bin/zsh',
      ['-ilc', 'env'],
      expect.objectContaining({ encoding: 'utf8' }),
    )
  })

  it('treats exec failures and missing PATH lines as a failed probe', () => {
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/bash', PATH: '/usr/bin' }
    execFileSyncMock.mockImplementation(() => {
      throw new Error('spawn failed')
    })
    expect(ensureLoginShellPath({ env, platform: 'linux', exists: () => true })).toBeUndefined()
    execFileSyncMock.mockReturnValue('no path exported\n')
    expect(ensureLoginShellPath({ env, platform: 'linux', exists: () => true })).toBeUndefined()
  })
})
