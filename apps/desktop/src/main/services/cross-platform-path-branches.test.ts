import { describe, expect, it } from 'vitest'
import { sameCommandCwd } from './command-cwd.js'
import { sameOrInsideRepo } from './git-worktree-status.js'
import { supportsUpdateCheck } from './update-helpers.js'

function withPlatform(platform: NodeJS.Platform, run: () => void): void {
  const original = process.platform
  Object.defineProperty(process, 'platform', { value: platform })
  try {
    run()
  } finally {
    Object.defineProperty(process, 'platform', { value: original })
  }
}

/** Exercises both sides of `process.platform` checks on every CI OS (Windows lags global branch % otherwise). */
describe('cross-platform path branches', () => {
  it('sameOrInsideRepo on Windows and POSIX roots', () => {
    withPlatform('win32', () => {
      expect(sameOrInsideRepo('C:/Repo', 'c:/repo/nested/file.txt')).toBe(true)
      expect(sameOrInsideRepo('C:/Repo', 'D:/outside')).toBe(false)
    })
    withPlatform('linux', () => {
      expect(sameOrInsideRepo('/repo', '/repo/nested')).toBe(true)
      expect(sameOrInsideRepo('/repo', '/outside')).toBe(false)
    })
  })

  it('sameCommandCwd on Windows and POSIX paths', () => {
    withPlatform('win32', () => {
      expect(sameCommandCwd('C:/Work/A', 'c:/work/a')).toBe(true)
      expect(sameCommandCwd('C:/Work/A', 'C:/Work/B')).toBe(false)
    })
    withPlatform('linux', () => {
      expect(sameCommandCwd('/work/a', '/work/a')).toBe(true)
      expect(sameCommandCwd('/work/a', '/work/b')).toBe(false)
    })
  })

  it('supportsUpdateCheck for desktop platforms', () => {
    expect(supportsUpdateCheck('win32')).toBe(true)
    expect(supportsUpdateCheck('darwin')).toBe(true)
    expect(supportsUpdateCheck('linux')).toBe(true)
    expect(supportsUpdateCheck('freebsd')).toBe(false)
  })
})
