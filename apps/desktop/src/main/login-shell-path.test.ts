import { describe, expect, it, vi } from 'vitest'
import {
  ensureLoginShellPath,
  loginShellCandidates,
  mergeLoginPath,
  shouldProbeLoginShell,
} from './login-shell-path.js'

describe('shouldProbeLoginShell', () => {
  it('probes desktop launches on macOS and Linux only', () => {
    expect(shouldProbeLoginShell({}, 'darwin')).toBe(true)
    expect(shouldProbeLoginShell({}, 'linux')).toBe(true)
    expect(shouldProbeLoginShell({}, 'win32')).toBe(false)
  })

  it('skips CI, automation and the explicit opt-out', () => {
    expect(shouldProbeLoginShell({ CI: 'true' }, 'darwin')).toBe(false)
    expect(shouldProbeLoginShell({ CI: '0' }, 'darwin')).toBe(true)
    expect(shouldProbeLoginShell({ CAIRN_USER_DATA_DIR: '/tmp/x' }, 'darwin')).toBe(false)
    expect(shouldProbeLoginShell({ CAIRN_DISABLE_LOGIN_SHELL_PATH: '1' }, 'darwin')).toBe(false)
  })
})

describe('loginShellCandidates', () => {
  it('prefers an absolute $SHELL and falls back to platform defaults', () => {
    expect(loginShellCandidates({ SHELL: '/opt/homebrew/bin/fish' }, 'darwin')).toEqual([
      '/opt/homebrew/bin/fish',
      '/bin/zsh',
      '/bin/bash',
      '/bin/sh',
    ])
    expect(loginShellCandidates({ SHELL: 'zsh' }, 'linux')).toEqual(['/bin/bash', '/bin/sh'])
    expect(loginShellCandidates({}, 'linux')).toEqual(['/bin/bash', '/bin/sh'])
  })
})

describe('mergeLoginPath', () => {
  it('puts the login shell first, drops duplicates and unsafe entries', () => {
    expect(mergeLoginPath('/usr/bin:/bin', '/opt/homebrew/bin:/usr/bin:.:relative::/bin')).toBe(
      '/opt/homebrew/bin:/usr/bin:/bin',
    )
  })

  it('keeps the inherited PATH when the probe is empty', () => {
    expect(mergeLoginPath('/usr/bin:/bin', '')).toBe('/usr/bin:/bin')
  })

  it('handles a missing login or inherited PATH', () => {
    expect(mergeLoginPath(undefined, '/usr/bin:/bin')).toBe('/usr/bin:/bin')
    expect(mergeLoginPath('/opt/bin', undefined)).toBe('/opt/bin')
    expect(mergeLoginPath(undefined, undefined)).toBe('')
  })
})

describe('ensureLoginShellPath', () => {
  it('merges Homebrew and version-manager directories into PATH', () => {
    const env: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
    const probe = vi.fn(
      () => '/opt/homebrew/bin:/Users/me/.nvm/versions/node/v24/bin:/usr/bin:/bin',
    )

    expect(ensureLoginShellPath({ env, platform: 'darwin', exists: () => true, probe })).toBe(
      '/opt/homebrew/bin:/Users/me/.nvm/versions/node/v24/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    )
    expect(probe).toHaveBeenCalledWith('/bin/zsh')
    expect(env['PATH']).toBe(
      '/opt/homebrew/bin:/Users/me/.nvm/versions/node/v24/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    )
  })

  it('leaves PATH untouched when no shell, the probe fails, or nothing is new', () => {
    const missing: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '/usr/bin' }
    expect(
      ensureLoginShellPath({ env: missing, platform: 'darwin', exists: () => false }),
    ).toBeUndefined()
    expect(missing['PATH']).toBe('/usr/bin')

    const failed: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '/usr/bin' }
    expect(
      ensureLoginShellPath({
        env: failed,
        platform: 'darwin',
        exists: () => true,
        probe: () => undefined,
      }),
    ).toBeUndefined()
    expect(failed['PATH']).toBe('/usr/bin')

    const same: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '/usr/bin' }
    expect(
      ensureLoginShellPath({
        env: same,
        platform: 'darwin',
        exists: () => true,
        probe: () => '/usr/bin',
      }),
    ).toBeUndefined()
    expect(same['PATH']).toBe('/usr/bin')
  })

  it('returns undefined when the merged PATH is empty or unchanged', () => {
    const empty: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '' }
    expect(
      ensureLoginShellPath({
        env: empty,
        platform: 'darwin',
        exists: () => true,
        probe: () => '.:relative',
      }),
    ).toBeUndefined()
    expect(empty['PATH']).toBe('')

    const unchanged: NodeJS.ProcessEnv = { SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' }
    expect(
      ensureLoginShellPath({
        env: unchanged,
        platform: 'darwin',
        exists: () => true,
        probe: () => '/usr/bin:/bin',
      }),
    ).toBeUndefined()
  })

  it('does nothing on Windows or in automation', () => {
    const env: NodeJS.ProcessEnv = { PATH: 'C:\\Windows' }
    const probe = vi.fn(() => '/opt/homebrew/bin')
    expect(ensureLoginShellPath({ env, platform: 'win32', probe })).toBeUndefined()
    expect(probe).not.toHaveBeenCalled()

    const ci: NodeJS.ProcessEnv = { CI: '1', SHELL: '/bin/zsh', PATH: '/usr/bin' }
    expect(ensureLoginShellPath({ env: ci, platform: 'darwin', probe })).toBeUndefined()
    expect(ci['PATH']).toBe('/usr/bin')
  })
})
