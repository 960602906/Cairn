import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderFallbackHtml, writeFallbackHtml } from './fallback-page.js'
import {
  createFatalHandler,
  createMinimalMainLogger,
  installGlobalErrorHandlers,
  isHeadlessEnvironment,
} from './fatal-handler.js'

const tempDirs: string[] = []
function makeDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('fatal-handler & fallback-page', () => {
  it('detects headless environments', () => {
    expect(isHeadlessEnvironment({})).toBe(false)
    expect(isHeadlessEnvironment({ CI: 'true' })).toBe(true)
    expect(isHeadlessEnvironment({ CI: '1' })).toBe(true)
    expect(isHeadlessEnvironment({ CAIRN_HEADLESS: '1' })).toBe(true)
    expect(isHeadlessEnvironment({ CAIRN_NO_ERROR_BOX: '1' })).toBe(true)
  })

  it('writes redacted fatal logs, deduplicates repeated errors, and skips error box in headless mode', () => {
    const dir = makeDir('cairn-fatal-')
    const logsDir = path.join(dir, 'logs')
    const homeDir = path.join(dir, 'home')
    const showErrorBox = vi.fn()
    const exit = vi.fn()

    const headlessHandler = createFatalHandler({
      logsDir,
      dataDir: dir,
      homeDir,
      knownSecrets: () => ['sk-secret-12345'],
      isHeadless: true,
      showErrorBox,
      exit,
    })

    const err = new Error(`boom at ${homeDir}/secret with sk-secret-12345`)
    headlessHandler.handleFatal({
      code: 'CAIRN_STARTUP_FAILED',
      stage: 'startup_import',
      error: err,
    })
    headlessHandler.handleFatal({
      code: 'CAIRN_STARTUP_FAILED',
      stage: 'startup_import',
      error: err,
    })

    expect(showErrorBox).not.toHaveBeenCalled()
    expect(exit).toHaveBeenCalledTimes(1)
    expect(exit).toHaveBeenCalledWith(1)

    exit.mockClear()
    const noExitFirst = createFatalHandler({
      logsDir,
      dataDir: dir,
      homeDir,
      isHeadless: true,
      exit,
    })
    const dup = new Error('duplicate without handling flag')
    noExitFirst.handleFatal({ code: 'CAIRN_DUP', stage: 'stage', error: dup }, { exitAfter: false })
    noExitFirst.handleFatal({ code: 'CAIRN_DUP', stage: 'stage', error: dup })
    expect(exit).toHaveBeenCalledTimes(1)

    const logContent = readFileSync(path.join(logsDir, 'main.log'), 'utf8')
    expect(logContent).toContain('CAIRN_STARTUP_FAILED')
    expect(logContent).not.toContain('sk-secret-12345')
    expect(logContent).not.toContain(homeDir)
  })

  it('shows error box in interactive desktop mode and wires global process handlers', () => {
    const dir = makeDir('cairn-fatal-ui-')
    const logsDir = path.join(dir, 'logs')
    const showErrorBox = vi.fn()
    const exit = vi.fn()

    const handler = createFatalHandler({
      logsDir,
      dataDir: dir,
      homeDir: os.homedir(),
      isHeadless: false,
      showErrorBox,
      exit,
    })

    const listeners = new Map<string, (...args: unknown[]) => void>()
    const proc = {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener)
      },
      removeListener: (event: string) => {
        listeners.delete(event)
      },
    }

    const dispose = installGlobalErrorHandlers(handler, proc)
    listeners.get('uncaughtException')?.(new Error('uncaught boom'))
    listeners.get('unhandledRejection')?.('plain string rejection')

    expect(showErrorBox).toHaveBeenCalledTimes(2)
    expect(showErrorBox.mock.calls[0]?.[1]).toContain('CAIRN_MAIN_UNCAUGHT')
    expect(showErrorBox.mock.calls[1]?.[1]).toContain('CAIRN_MAIN_REJECTION')
    expect(exit).toHaveBeenCalledWith(1)

    dispose()
    expect(listeners.size).toBe(0)

    // logger 与 showErrorBox 抛错时不二次崩溃
    const resilient = createFatalHandler({
      logsDir,
      dataDir: dir,
      homeDir: os.homedir(),
      isHeadless: false,
      logger: {
        level: 'info',
        setLevel: () => undefined,
        isEnabled: () => true,
        child() {
          return this
        },
        debug: () => undefined,
        info: () => undefined,
        warn: () => undefined,
        error: () => {
          throw new Error('disk full')
        },
      },
      showErrorBox: () => {
        throw new Error('no display')
      },
      exit,
    })
    expect(() =>
      resilient.handleFatal({ code: 'CAIRN_TEST', stage: 'test', error: 'plain-err' }),
    ).not.toThrow()

    // 默认参数构造最小日志器与 fatalHandler（不传可选回调、exitAfter: false）
    const defaultLogger = createMinimalMainLogger(logsDir, os.homedir())
    defaultLogger.info('minimal-ok')
    const minimal = createFatalHandler({ logsDir, dataDir: dir, homeDir: os.homedir() })
    expect(() =>
      minimal.handleFatal(
        { code: 'CAIRN_NON_FATAL', stage: 'test', error: 'non-fatal' },
        { exitAfter: false },
      ),
    ).not.toThrow()
  })

  it('renders and writes self-contained fallback HTML with escaped values', () => {
    const dir = makeDir('cairn-fallback-')
    const target = path.join(dir, 'fallback.html')
    const content = {
      code: 'CAIRN_RENDERER_CRASHED',
      reason: 'crashed <script>',
      logsDir: '/tmp/logs',
      dataDir: '/tmp/data',
      title: 'Cairn — Recovery',
      heading: 'Window crashed',
      description: 'Logs written locally',
      retryLabel: 'Retry',
      openLogsLabel: 'Open Logs',
      openDataLabel: 'Open Data',
      copyLabel: 'Copy',
      copiedLabel: 'Copied',
      noUploadNote: 'Never uploaded automatically.',
    }
    const html = renderFallbackHtml(content)
    expect(html).toContain('crashed &lt;script&gt;')
    expect(html).not.toContain('crashed <script>')
    expect(html).toContain("app.fallbackAction', { action }")

    writeFallbackHtml(target, content)
    expect(readFileSync(target, 'utf8')).toBe(html)
  })
})
