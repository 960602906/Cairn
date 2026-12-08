import { existsSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as pty from 'node-pty'

const TIMEOUT_MS = 15_000

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function nativeInfo() {
  const resolved = import.meta.resolve('node-pty')
  const packageRoot = join(dirname(fileURLToPath(resolved)), '..')
  const prebuildDir = join(packageRoot, 'prebuilds', `${process.platform}-${process.arch}`)
  const helper = join(prebuildDir, 'spawn-helper')
  return {
    nodePty: resolved,
    prebuildDir,
    prebuildPresent: existsSync(prebuildDir),
    helper: existsSync(helper) ? helper : null,
    helperMode: existsSync(helper) ? (statSync(helper).mode & 0o777).toString(8) : null,
    helperExecutable: existsSync(helper) ? (statSync(helper).mode & 0o111) !== 0 : null,
  }
}

export function runtimeInfo() {
  return {
    platform: process.platform,
    arch: process.arch,
    node: process.versions.node,
    electron: process.versions.electron ?? null,
    modules: process.versions.modules,
    napi: process.versions.napi ?? null,
    shell: process.env.SHELL ?? null,
    comspec: process.env.ComSpec ?? null,
    ...nativeInfo(),
  }
}

function waitFor(state, marker, timeoutMs = TIMEOUT_MS) {
  if (state.output.includes(marker)) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(
        new Error(
          `Timed out waiting for ${JSON.stringify(marker)}; output tail:\n${state.output.slice(-4000)}`,
        ),
      )
    }, timeoutMs)
    const check = () => {
      if (!state.output.includes(marker)) return
      cleanup()
      resolve()
    }
    const cleanup = () => {
      clearTimeout(timer)
      state.waiters.delete(check)
    }
    state.waiters.add(check)
  })
}

function waitForExit(state, timeoutMs = TIMEOUT_MS) {
  if (state.exited) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup()
      reject(new Error('Timed out waiting for PTY exit'))
    }, timeoutMs)
    const check = () => {
      if (!state.exited) return
      cleanup()
      resolve()
    }
    const cleanup = () => {
      clearTimeout(timer)
      state.waiters.delete(check)
    }
    state.waiters.add(check)
  })
}

/**
 * 启动一个 PTY，按顺序写入命令并等待输出标记。所有等待都带超时，失败时输出尾部
 * 便于判断是加载失败、没有 TTY，还是 resize 没有生效。
 */
export async function runPty({
  label,
  file,
  args = [],
  cwd = process.cwd(),
  env = {},
  cols = 80,
  rows = 24,
  steps,
  expectedExit = 0,
}) {
  const state = {
    output: '',
    exited: false,
    exitCode: undefined,
    signal: undefined,
    waiters: new Set(),
  }
  const term = pty.spawn(file, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd,
    env: { ...process.env, TERM: 'xterm-256color', ...env },
  })
  term.onData((data) => {
    state.output += data
    for (const waiter of state.waiters) waiter()
  })
  term.onExit(({ exitCode, signal }) => {
    state.exited = true
    state.exitCode = exitCode
    state.signal = signal
    for (const waiter of state.waiters) waiter()
  })

  try {
    for (const step of steps) {
      if (step.type === 'write') {
        term.write(step.data)
      } else if (step.type === 'wait') {
        await waitFor(state, step.marker)
      } else if (step.type === 'resize') {
        term.resize(step.cols, step.rows)
      } else if (step.type === 'sleep') {
        await sleep(step.ms)
      } else {
        throw new Error(`Unknown step: ${step.type}`)
      }
    }
    await waitForExit(state)
    if (state.exitCode !== expectedExit) {
      throw new Error(
        `Expected exit ${expectedExit}, got ${state.exitCode} (signal=${state.signal})`,
      )
    }
    return {
      label,
      ok: true,
      shell: file,
      args,
      exitCode: state.exitCode,
      signal: state.signal,
      output: state.output.slice(-4000),
    }
  } finally {
    try {
      term.kill()
    } catch {
      // 已经退出时 kill 可能抛错，忽略。
    }
  }
}

/**
 * 用当前运行时启动一个 Node REPL 作为一个跨平台的 TTY。`ELECTRON_RUN_AS_NODE`
 * 让 Electron 可执行文件按 Node 运行，这样在 Node 与 Electron 下测试的是同一段代码。
 */
export function nodePtySteps() {
  const size = (marker) =>
    `console.log('${marker}' + process.stdout.columns + 'x' + process.stdout.rows + ' TTY=' + process.stdout.isTTY)`
  return [
    { type: 'write', data: `console.log('__CAIRN_READY__')\r` },
    { type: 'wait', marker: '__CAIRN_READY__' },
    { type: 'write', data: `${size('__CAIRN_SIZE_BEFORE__')}\r` },
    { type: 'wait', marker: '__CAIRN_SIZE_BEFORE__80x24 TTY=true' },
    { type: 'resize', cols: 100, rows: 40 },
    { type: 'sleep', ms: 300 },
    { type: 'write', data: `${size('__CAIRN_SIZE_AFTER__')}\r` },
    { type: 'wait', marker: '__CAIRN_SIZE_AFTER__100x40 TTY=true' },
    { type: 'write', data: 'process.exit(7)\r' },
  ]
}

export async function runNodePtyScenario() {
  return runPty({
    label: 'node-repl',
    file: process.execPath,
    args: ['-i'],
    env: { ELECTRON_RUN_AS_NODE: '1' },
    steps: nodePtySteps(),
    expectedExit: 7,
  })
}

function unixShell() {
  const preferred = process.env.SHELL
  if (preferred?.startsWith('/') && existsSync(preferred)) return preferred
  for (const candidate of ['/bin/zsh', '/bin/bash', '/bin/sh']) {
    if (existsSync(candidate)) return candidate
  }
  return '/bin/sh'
}

function windowsShell() {
  // Windows 10+ 自带 Windows PowerShell；ConPTY 的 resize 用 [Console] 读取窗口尺寸。
  return process.env.CAIRN_SPIKE_SHELL ?? 'powershell.exe'
}

export async function runShellPtyScenario() {
  const windows = process.platform === 'win32'
  const file = windows ? windowsShell() : unixShell()
  const args = windows ? ['-NoLogo', '-NoProfile'] : []
  const sizeCommand = windows
    ? `Write-Output ("__CAIRN_SIZE_BEFORE__" + [Console]::WindowWidth + "x" + [Console]::WindowHeight)\r`
    : `printf '__CAIRN_SIZE_BEFORE__%sx%s\\n' "$(stty size | cut -d' ' -f2)" "$(stty size | cut -d' ' -f1)"\r`
  const afterSizeCommand = windows
    ? `Write-Output ("__CAIRN_SIZE_AFTER__" + [Console]::WindowWidth + "x" + [Console]::WindowHeight)\r`
    : `printf '__CAIRN_SIZE_AFTER__%sx%s\\n' "$(stty size | cut -d' ' -f2)" "$(stty size | cut -d' ' -f1)"\r`
  const readyCommand = windows
    ? `Write-Output '__CAIRN_READY__'\r`
    : `printf '__CAIRN_READY__\\n'\r`
  const exitCommand = windows ? 'exit 7\r' : 'exit 7\r'
  const steps = [
    { type: 'write', data: readyCommand },
    { type: 'wait', marker: '__CAIRN_READY__' },
    { type: 'write', data: sizeCommand },
    { type: 'wait', marker: '__CAIRN_SIZE_BEFORE__80x24' },
    { type: 'resize', cols: 100, rows: 40 },
    { type: 'sleep', ms: 300 },
    { type: 'write', data: afterSizeCommand },
    { type: 'wait', marker: '__CAIRN_SIZE_AFTER__100x40' },
    { type: 'write', data: exitCommand },
  ]
  return runPty({ label: 'login-shell', file, args, steps, expectedExit: 7 })
}

export async function runAll() {
  const results = []
  const info = runtimeInfo()
  for (const [name, run] of [
    ['node', runNodePtyScenario],
    ['shell', runShellPtyScenario],
  ]) {
    try {
      results.push({ name, ...(await run()) })
    } catch (error) {
      results.push({
        name,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }
  return {
    info,
    ok: results.every((result) => result.ok),
    results,
  }
}

export function report(result) {
  console.log(JSON.stringify(result, null, 2))
  if (!result.ok) process.exitCode = 1
}
