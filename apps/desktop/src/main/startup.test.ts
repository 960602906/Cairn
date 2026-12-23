import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configureElectronRuntime,
  isHeadlessRuntime,
  readHardwareAcceleration,
} from './electron-runtime.js'

const dirs: string[] = []

function settingsFile(content: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), 'cairn-runtime-'))
  dirs.push(dir)
  const file = join(dir, 'settings.json')
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  return file
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const desktopEnv = (extra: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
  PATH: '/usr/bin:/bin',
  ...extra,
})

describe('configureElectronRuntime', () => {
  it('falls back to process.platform when runtime options omit platform', () => {
    const appendSwitch = vi.fn()
    configureElectronRuntime(desktopEnv({ DISPLAY: ':0' }), { appendSwitch }, {})
    expect(appendSwitch).not.toHaveBeenCalled()
  })

  it('keeps GPU acceleration on by default for desktop launches', () => {
    const appendSwitch = vi.fn()

    configureElectronRuntime(desktopEnv(), { appendSwitch }, { platform: 'darwin' })

    expect(appendSwitch).not.toHaveBeenCalled()
  })

  it('disables GPU when hardware acceleration is turned off in settings', () => {
    const appendSwitch = vi.fn()

    configureElectronRuntime(
      desktopEnv(),
      { appendSwitch },
      { platform: 'win32', hardwareAcceleration: false },
    )

    expect(appendSwitch).toHaveBeenCalledWith('disable-gpu')
    expect(appendSwitch).toHaveBeenCalledWith('disable-software-rasterizer')
  })

  it('disables GPU in CI and headless Linux environments', () => {
    const ci = vi.fn()
    configureElectronRuntime(
      desktopEnv({ CI: 'true' }),
      { appendSwitch: ci },
      { platform: 'darwin' },
    )
    expect(ci).toHaveBeenCalledWith('disable-gpu')

    const headless = vi.fn()
    configureElectronRuntime(desktopEnv(), { appendSwitch: headless }, { platform: 'linux' })
    expect(headless).toHaveBeenCalledWith('disable-gpu')

    const display = vi.fn()
    configureElectronRuntime(
      desktopEnv({ DISPLAY: ':0' }),
      { appendSwitch: display },
      { platform: 'linux' },
    )
    expect(display).not.toHaveBeenCalled()
  })

  it('honours the explicit override before settings and environment', () => {
    const enabled = vi.fn()
    configureElectronRuntime(
      desktopEnv({ CI: 'true', CAIRN_ENABLE_GPU: '1' }),
      { appendSwitch: enabled },
      { platform: 'darwin', hardwareAcceleration: false },
    )
    expect(enabled).not.toHaveBeenCalled()

    const disabled = vi.fn()
    configureElectronRuntime(
      desktopEnv({ CAIRN_ENABLE_GPU: '0' }),
      { appendSwitch: disabled },
      { platform: 'darwin' },
    )
    expect(disabled).toHaveBeenCalledWith('disable-gpu')
  })

  it('treats only explicit non-false CI values as headless', () => {
    expect(isHeadlessRuntime({ CI: 'false' }, 'darwin')).toBe(false)
    expect(isHeadlessRuntime({ CI: '0' }, 'darwin')).toBe(false)
    expect(isHeadlessRuntime({ CI: '1' }, 'darwin')).toBe(true)
    expect(isHeadlessRuntime({ CAIRN_HEADLESS: '1' }, 'win32')).toBe(true)
    expect(isHeadlessRuntime({ WAYLAND_DISPLAY: 'wayland-0' }, 'linux')).toBe(false)
  })
})

describe('readHardwareAcceleration', () => {
  it('reads an explicit false and ignores everything else', () => {
    expect(readHardwareAcceleration(settingsFile({ hardwareAcceleration: false }))).toBe(false)
    expect(readHardwareAcceleration(settingsFile({ hardwareAcceleration: true }))).toBeUndefined()
    expect(readHardwareAcceleration(settingsFile({}))).toBeUndefined()
    expect(readHardwareAcceleration(settingsFile('not json'))).toBeUndefined()
    expect(readHardwareAcceleration(settingsFile([]))).toBeUndefined()
    expect(readHardwareAcceleration(settingsFile('null'))).toBeUndefined()
    expect(readHardwareAcceleration(join(tmpdir(), 'cairn-missing-settings.json'))).toBeUndefined()
  })
})
