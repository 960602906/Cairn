import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CRASH_LOOP_THRESHOLD,
  CRASH_LOOP_WINDOW_MS,
  SAFE_MODE_DISABLED_SERVICES,
  getActiveSafeMode,
  initSafeMode,
  isManualSafeMode,
  readCrashState,
  setActiveSafeMode,
  stripSafeModeArgs,
} from './safe-mode.js'

const dirs: string[] = []
function tempFile(name = 'crash-state.json'): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-safe-mode-'))
  dirs.push(dir)
  return join(dir, name)
}

afterEach(() => {
  while (dirs.length > 0) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('safe-mode', () => {
  it('treats missing or corrupt crash-state.json as empty state', () => {
    const file = tempFile()
    expect(readCrashState(file)).toEqual({ abnormalTimestamps: [] })

    writeFileSync(file, '{not valid json', 'utf8')
    expect(readCrashState(file)).toEqual({ abnormalTimestamps: [] })

    writeFileSync(file, '[]', 'utf8')
    expect(readCrashState(file)).toEqual({ abnormalTimestamps: [] })
  })

  it('enters safe mode via --safe-mode flag or CAIRN_SAFE_MODE=1', () => {
    expect(isManualSafeMode(['node', 'app', '--safe-mode'], {})).toBe(true)
    expect(isManualSafeMode(['node', 'app'], { CAIRN_SAFE_MODE: '1' })).toBe(true)
    expect(isManualSafeMode(['node', 'app'], {})).toBe(false)
    expect(stripSafeModeArgs(['--safe-mode', '--foo', '--safe-mode'])).toEqual(['--foo'])

    const file = tempFile()
    const ctrl = initSafeMode({ file, argv: ['--safe-mode'], env: {}, now: () => 1_000_000 })
    expect(ctrl.status()).toEqual({
      enabled: true,
      reason: 'manual',
      recentCrashCount: 0,
      disabledServices: [...SAFE_MODE_DISABLED_SERVICES],
    })
  })

  it('triggers crash_loop safe mode after 3 abnormal launches within 10 minutes', () => {
    const file = tempFile()
    let clock = 10_000_000

    for (let i = 0; i < CRASH_LOOP_THRESHOLD; i++) {
      const ctrl = initSafeMode({ file, argv: [], env: {}, now: () => clock })
      expect(ctrl.status().enabled).toBe(false)
      // Simulate hard crash (no markCleanExit) or fatal error
      if (i === 0) ctrl.recordFatal(clock + 100)
      clock += 60_000
    }

    const next = initSafeMode({ file, argv: [], env: {}, now: () => clock })
    expect(next.status()).toEqual({
      enabled: true,
      reason: 'crash_loop',
      recentCrashCount: CRASH_LOOP_THRESHOLD,
      disabledServices: [...SAFE_MODE_DISABLED_SERVICES],
    })

    // Safe mode launch itself does not add another abnormal launch
    const repeat = initSafeMode({ file, argv: [], env: {}, now: () => clock + 1000 })
    expect(repeat.status().enabled).toBe(true)
    expect(repeat.status().recentCrashCount).toBe(CRASH_LOOP_THRESHOLD)

    // Exiting safe mode clears history
    repeat.clearHistory()
    const recovered = initSafeMode({ file, argv: [], env: {}, now: () => clock + 2000 })
    expect(recovered.status().enabled).toBe(false)
    expect(recovered.status().recentCrashCount).toBe(0)
  })

  it('prunes crashes outside the 10-minute window and respects clean exit', () => {
    const file = tempFile()
    let clock = 10_000_000

    const first = initSafeMode({ file, argv: [], env: {}, now: () => clock })
    first.recordFatal(clock + 50)
    // Calling recordFatal twice in the same launch does not double-count
    first.recordFatal(clock + 60)

    clock += 1000
    const second = initSafeMode({ file, argv: [], env: {}, now: () => clock })
    second.markCleanExit()
    // Clean exit does not count as abnormal
    const afterClean = initSafeMode({ file, argv: [], env: {}, now: () => clock + 1000 })
    expect(afterClean.status().recentCrashCount).toBe(1)

    // Jump past the 10-minute window
    clock += CRASH_LOOP_WINDOW_MS + 5_000
    const expired = initSafeMode({ file, argv: [], env: {}, now: () => clock })
    expect(expired.status().recentCrashCount).toBe(0)
    expect(expired.status().enabled).toBe(false)
  })

  it('does not write crash-state.json in readOnly mode and exposes active singleton', () => {
    // Default fallback before setActiveSafeMode is called
    expect(getActiveSafeMode().status().enabled).toBe(false)
    getActiveSafeMode().recordFatal()
    getActiveSafeMode().markCleanExit()
    getActiveSafeMode().clearHistory()

    const file = tempFile()
    // Pre-existing recorded activeLaunch is not double-counted
    writeFileSync(
      file,
      JSON.stringify({
        abnormalTimestamps: [4_990_000],
        activeLaunch: { startedAt: 4_995_000, recorded: true },
      }),
      'utf8',
    )
    expect(readCrashState(file).activeLaunch?.recorded).toBe(true)

    const preview = initSafeMode({
      file,
      argv: [],
      env: { CAIRN_SAFE_MODE: '1' },
      readOnly: true,
      now: () => 5_000_000,
    })
    expect(preview.status().enabled).toBe(true)
    expect(preview.status().recentCrashCount).toBe(1)
    preview.recordFatal()
    preview.markCleanExit()

    setActiveSafeMode(preview)
    expect(getActiveSafeMode().status().enabled).toBe(true)
  })
})
