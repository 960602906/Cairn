import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TERMINAL_SNAPSHOT_MAX, TERMINAL_WRITE_MAX } from '@cairn/protocol'
import {
  createTerminalService,
  resolveTerminalShell,
  sanitizeTerminalEnvironment,
  type TerminalPty,
  type TerminalServiceOptions,
} from './terminal-service.js'

interface FakePty {
  readonly pty: TerminalPty
  data(text: string): void
  exit(exitCode: number, signal?: number): void
}

function fakePty(): FakePty {
  let onData: ((data: string) => void) | undefined
  let onExit: ((event: { exitCode: number; signal?: number }) => void) | undefined
  const pty: TerminalPty = {
    onData: vi.fn((listener: (data: string) => void) => {
      onData = listener
    }),
    onExit: vi.fn((listener: (event: { exitCode: number; signal?: number }) => void) => {
      onExit = listener
    }),
    write: vi.fn(),
    resize: vi.fn(),
    kill: vi.fn(),
    pause: vi.fn(),
    resume: vi.fn(),
  }
  return {
    pty,
    data: (text) => onData?.(text),
    exit: (exitCode, signal) => onExit?.({ exitCode, ...(signal === undefined ? {} : { signal }) }),
  }
}

function setup(overrides: Partial<TerminalServiceOptions> = {}) {
  const ptys: FakePty[] = []
  let nextId = 1
  const spawn = vi.fn(async () => {
    const fake = fakePty()
    ptys.push(fake)
    return fake.pty
  })
  const service = createTerminalService({
    getSession: (sessionId) =>
      sessionId.startsWith('s') ? { workspacePath: `/work/${sessionId}` } : undefined,
    spawn,
    load: async () => undefined,
    platform: 'darwin',
    env: {
      SHELL: '/bin/zsh',
      PATH: '/bin:/usr/bin',
      CAIRN_USER_DATA_DIR: '/tmp/cairn',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--trace-warnings',
    },
    exists: (path) => ['/bin/zsh', '/bin/bash', '/bin/sh'].includes(path),
    isDirectory: (path) => path.startsWith('/work/'),
    id: () => `t${nextId++}`,
    ...overrides,
  })
  return { service, spawn, ptys }
}

const openInput = { sessionId: 's1', cols: 100, rows: 30 }

beforeEach(() => {
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
})

describe('resolveTerminalShell', () => {
  it('Unix 优先 $SHELL，其次 zsh、bash、sh', () => {
    const exists = vi.fn((path: string) => path === '/custom/zsh' || path === '/bin/bash')
    expect(
      resolveTerminalShell({ platform: 'darwin', env: { SHELL: '/custom/zsh' }, exists }),
    ).toBe('/custom/zsh')
    expect(resolveTerminalShell({ platform: 'linux', env: { SHELL: '/missing' }, exists })).toBe(
      '/bin/bash',
    )
    expect(
      resolveTerminalShell({
        platform: 'linux',
        env: { SHELL: 'relative/zsh' },
        exists: (path) => path === '/bin/sh',
      }),
    ).toBe('/bin/sh')
  })

  it('Windows 依次找 pwsh、PowerShell、cmd，最后回退 ComSpec', () => {
    const dirs = 'C:\\Tools;C:\\Windows\\System32'
    const exists = vi.fn((path: string) => path === 'C:\\Tools\\pwsh.exe')
    expect(resolveTerminalShell({ platform: 'win32', env: { PATH: dirs }, exists })).toBe(
      'C:\\Tools\\pwsh.exe',
    )
    expect(
      resolveTerminalShell({
        platform: 'win32',
        env: { PATH: 'C:\\Windows\\System32' },
        exists: (path) => path === 'C:\\Windows\\System32\\powershell.exe',
      }),
    ).toBe('C:\\Windows\\System32\\powershell.exe')
    expect(
      resolveTerminalShell({
        platform: 'win32',
        env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        exists: (path) => path === 'C:\\Windows\\System32\\cmd.exe',
      }),
    ).toBe('C:\\Windows\\System32\\cmd.exe')
  })
})

describe('sanitizeTerminalEnvironment', () => {
  it('去掉 Electron/Cairn 内部变量与 NODE_OPTIONS，补终端变量', () => {
    const env = sanitizeTerminalEnvironment({
      PATH: '/bin',
      SHELL: '/bin/zsh',
      CAIRN_USER_DATA_DIR: '/tmp',
      cairn_test: '1',
      ELECTRON_RUN_AS_NODE: '1',
      NODE_OPTIONS: '--x',
      TERM: 'dumb',
    })
    expect(env).toEqual({
      PATH: '/bin',
      SHELL: '/bin/zsh',
      TERM: 'xterm-256color',
      COLORTERM: 'truecolor',
      TERM_PROGRAM: 'Cairn',
    })
  })
})

describe('createTerminalService：信息与打开', () => {
  it('报告 Shell；PTY 加载失败或没有 Shell 时给出原因', async () => {
    const ok = setup()
    await expect(ok.service.info()).resolves.toEqual({ available: true, shell: '/bin/zsh' })

    const broken = setup({ load: async () => Promise.reject(new Error('missing')) })
    await expect(broken.service.info()).resolves.toEqual({
      available: false,
      reason: 'pty_load_failed',
    })

    const noShell = setup({ exists: () => false })
    await expect(noShell.service.info()).resolves.toEqual({
      available: false,
      reason: 'shell_not_found',
    })
  })

  it('用会话工作目录启动登录 Shell，并传入清理后的环境与尺寸', async () => {
    const { service, spawn } = setup()
    const result = await service.open('owner-a', openInput)
    expect(result).toEqual({
      terminalId: 't1',
      shell: '/bin/zsh',
      cwd: '/work/s1',
      reattached: false,
      snapshot: '',
    })
    expect(spawn).toHaveBeenCalledWith({
      file: '/bin/zsh',
      args: [],
      cwd: '/work/s1',
      env: {
        SHELL: '/bin/zsh',
        PATH: '/bin:/usr/bin',
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        TERM_PROGRAM: 'Cairn',
      },
      cols: 100,
      rows: 30,
    })
  })

  it('切换标签后重连同一终端并回放最近输出', async () => {
    const { service, spawn, ptys } = setup()
    const events: string[] = []
    service.subscribe((event) => events.push(event.type === 'data' ? event.data : 'exit'))
    const first = await service.open('owner-a', openInput)
    ptys[0]!.data('hello')
    await vi.advanceTimersByTimeAsync(16)
    expect(events).toEqual(['hello'])

    const second = await service.open('owner-a', openInput)
    expect(second).toMatchObject({
      terminalId: first.terminalId,
      reattached: true,
      snapshot: 'hello',
    })
    expect(spawn).toHaveBeenCalledTimes(1)
    // 重连时快照已包含待推送输出，队列被清空，不会重复。
    await vi.advanceTimersByTimeAsync(16)
    expect(events).toEqual(['hello'])
  })

  it('拒绝不存在的会话与非目录工作区', async () => {
    const { service } = setup()
    await expect(
      service.open('owner-a', { ...openInput, sessionId: 'missing' }),
    ).rejects.toMatchObject({ code: 'terminal.session_not_found' })
    await expect(service.open('owner-a', { ...openInput, sessionId: 's1' })).resolves.toBeTruthy()
    const broken = setup({ isDirectory: () => false })
    await expect(broken.service.open('owner-a', openInput)).rejects.toMatchObject({
      code: 'terminal.invalid_cwd',
    })
  })

  it('超过 8 个终端时拒绝新终端', async () => {
    const { service } = setup()
    for (let index = 1; index <= 8; index += 1) {
      await service.open(`owner-${index}`, { ...openInput, sessionId: `s${index}` })
    }
    await expect(service.open('owner-9', { ...openInput, sessionId: 's9' })).rejects.toMatchObject({
      code: 'terminal.capacity',
    })
  })
})

describe('createTerminalService：输入、尺寸与所有权', () => {
  it('转发写入与 resize；关闭后不可再写', async () => {
    const { service, ptys } = setup()
    const { terminalId } = await service.open('owner-a', openInput)
    service.write('owner-a', { terminalId, data: 'ls\r' })
    service.resize('owner-a', { terminalId, cols: 120, rows: 40 })
    expect(ptys[0]!.pty.write).toHaveBeenCalledWith('ls\r')
    expect(ptys[0]!.pty.resize).toHaveBeenCalledWith(120, 40)

    service.close('owner-a', { terminalId })
    expect(ptys[0]!.pty.kill).toHaveBeenCalled()
    expect(() => service.write('owner-a', { terminalId, data: 'x' })).toThrow(
      expect.objectContaining({ code: 'terminal.not_found' }),
    )
  })

  it('其他窗口不能写、resize 或关闭该终端', async () => {
    const { service } = setup()
    const { terminalId } = await service.open('owner-a', openInput)
    expect(() => service.write('owner-b', { terminalId, data: 'x' })).toThrow(
      expect.objectContaining({ code: 'terminal.forbidden' }),
    )
    expect(() => service.resize('owner-b', { terminalId, cols: 80, rows: 24 })).toThrow(
      expect.objectContaining({ code: 'terminal.forbidden' }),
    )
    expect(() => service.close('owner-b', { terminalId })).toThrow(
      expect.objectContaining({ code: 'terminal.forbidden' }),
    )
  })

  it('窗口在 PTY 启动过程中关闭时不留下终端', async () => {
    let release!: (pty: TerminalPty) => void
    const pending = new Promise<TerminalPty>((resolve) => {
      release = resolve
    })
    let spawned!: () => void
    const spawnCalled = new Promise<void>((resolve) => {
      spawned = resolve
    })
    const fake = fakePty()
    const { service } = setup({
      spawn: () => {
        spawned()
        return pending
      },
    })
    const opening = service.open('owner-a', openInput)
    await spawnCalled
    service.disposeOwner('owner-a')
    release(fake.pty)
    await expect(opening).rejects.toMatchObject({ code: 'terminal.unavailable' })
    expect(fake.pty.kill).toHaveBeenCalled()
  })

  it('会话或项目移除时结束对应终端', async () => {
    const { service, ptys } = setup({
      getSession: (sessionId) => ({
        workspacePath: `/work/${sessionId}`,
        projectId: sessionId === 's1' ? 'p1' : 'p2',
      }),
    })
    await service.open('owner-a', { ...openInput, sessionId: 's1' })
    await service.open('owner-a', { ...openInput, sessionId: 's2' })
    service.disposeSession('s1')
    expect(ptys[0]!.pty.kill).toHaveBeenCalled()
    expect(ptys[1]!.pty.kill).not.toHaveBeenCalled()
    service.disposeProject('p2')
    expect(ptys[1]!.pty.kill).toHaveBeenCalled()
  })

  it('窗口销毁只结束自己创建的终端', async () => {
    const { service, ptys } = setup()
    const a = await service.open('owner-a', { ...openInput, sessionId: 's1' })
    const b = await service.open('owner-b', { ...openInput, sessionId: 's1' })
    service.disposeOwner('owner-a')
    expect(ptys[0]!.pty.kill).toHaveBeenCalled()
    expect(ptys[1]!.pty.kill).not.toHaveBeenCalled()
    expect(() => service.write('owner-a', { terminalId: a.terminalId, data: 'x' })).toThrow()
    expect(() => service.write('owner-b', { terminalId: b.terminalId, data: 'x' })).not.toThrow()
  })
})

describe('createTerminalService：输出与生命周期', () => {
  it('按帧合并输出，单条事件不超过 64 KiB', async () => {
    const { service, ptys } = setup()
    const events: string[] = []
    service.subscribe((event) => {
      if (event.type === 'data') events.push(event.data)
    })
    const { terminalId } = await service.open('owner-a', openInput)
    ptys[0]!.data('a')
    ptys[0]!.data('b')
    expect(events).toEqual([])
    await vi.advanceTimersByTimeAsync(16)
    expect(events).toEqual(['ab'])

    events.length = 0
    const large = 'x'.repeat(TERMINAL_WRITE_MAX + 10)
    ptys[0]!.data(large)
    await vi.advanceTimersByTimeAsync(16)
    expect(events.map((chunk) => chunk.length)).toEqual([TERMINAL_WRITE_MAX, 10])
    expect(events.join('')).toBe(large)
    expect(terminalId).toBe('t1')
  })

  it('输出超过高水位时暂停 PTY，回落后恢复', async () => {
    const { service, ptys } = setup()
    const { terminalId } = await service.open('owner-a', openInput)
    const events: string[] = []
    service.subscribe((event) => {
      if (event.type === 'data') events.push(event.data)
    })
    ptys[0]!.data('x'.repeat(1024 * 1024 + 1))
    expect(ptys[0]!.pty.pause).toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(16)
    expect(events.join('').length).toBe(1024 * 1024 + 1)
    expect(ptys[0]!.pty.resume).toHaveBeenCalled()
    expect(terminalId).toBe('t1')
  })

  it('退出时先推送剩余输出，再广播退出码', async () => {
    const { service, ptys } = setup()
    const events: string[] = []
    service.subscribe((event) => {
      if (event.type === 'data') events.push(`data:${event.data}`)
      else events.push(`exit:${event.exitCode}:${event.signal ?? 0}`)
    })
    const { terminalId } = await service.open('owner-a', openInput)
    ptys[0]!.data('bye')
    ptys[0]!.exit(7, 15)
    expect(events).toEqual(['data:bye', 'exit:7:15'])
    expect(() => service.write('owner-a', { terminalId, data: 'x' })).toThrow(
      expect.objectContaining({ code: 'terminal.not_found' }),
    )
  })

  it('回放窗口只保留最近 256 KiB', async () => {
    const { service, ptys } = setup()
    await service.open('owner-a', openInput)
    ptys[0]!.data(`${'a'.repeat(TERMINAL_SNAPSHOT_MAX)}END`)
    await vi.advanceTimersByTimeAsync(16)
    const second = await service.open('owner-a', openInput)
    expect(second.snapshot.length).toBe(TERMINAL_SNAPSHOT_MAX)
    expect(second.snapshot.endsWith('END')).toBe(true)
  })

  it('shutdown 结束全部终端并停止推送', async () => {
    const { service, ptys } = setup()
    await service.open('owner-a', openInput)
    await service.open('owner-b', { ...openInput, sessionId: 's2' })
    await service.shutdown()
    expect(ptys[0]!.pty.kill).toHaveBeenCalled()
    expect(ptys[1]!.pty.kill).toHaveBeenCalled()
    await expect(service.open('owner-a', openInput)).rejects.toMatchObject({
      code: 'terminal.unavailable',
    })
  })
})
