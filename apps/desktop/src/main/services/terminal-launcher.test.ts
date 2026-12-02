import type * as childProcess from 'node:child_process'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { RpcError, type ExternalTerminalPreset } from '@cairn/protocol'
import {
  createTerminalLauncher,
  defaultFindInPath,
  defaultSpawnCommand,
  splitCommandLine,
  TerminalErrorCode,
  type SpawnCommand,
} from './terminal-launcher.js'

/** 真实 spawn 由 mock 工厂捕获；默认透传，个别用例覆盖行为。 */
const spawnState = vi.hoisted(() => ({
  impl: undefined as unknown as typeof childProcess.spawn,
  spawnMock: vi.fn(),
}))
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof childProcess>()
  spawnState.impl = actual.spawn
  return { ...actual, spawn: spawnState.spawnMock }
})

describe('splitCommandLine', () => {
  it('splits plain tokens and respects single and double quotes', () => {
    expect(splitCommandLine('wezterm start --cwd {dir}')).toEqual([
      'wezterm',
      'start',
      '--cwd',
      '{dir}',
    ])
    expect(
      splitCommandLine(`"/Applications/My Term.app/bin/term" '--dir={dir}' "a\\"b\\\\c"`),
    ).toEqual(['/Applications/My Term.app/bin/term', '--dir={dir}', 'a"b\\c'])
    // 双引号内反斜杠后不是引号或反斜杠时按字面保留（Windows 路径常见）。
    expect(splitCommandLine(`"C:\\Users\\me"`)).toEqual(['C:\\Users\\me'])
    expect(splitCommandLine(`"a\\qb"`)).toEqual(['a\\qb'])
  })

  it('throws invalid_command for empty or unbalanced quotes', () => {
    for (const bad of ['', '   ', '""', 'term "unclosed', "term 'unclosed"]) {
      expect(() => splitCommandLine(bad)).toThrowError(RpcError)
      try {
        splitCommandLine(bad)
      } catch (error) {
        expect((error as RpcError).code).toBe(TerminalErrorCode.InvalidCommand)
      }
    }
  })
})

describe('createTerminalLauncher (macOS)', () => {
  it('detects installed macOS apps and opens Terminal by default', async () => {
    const spawned: SpawnCommand[] = []
    // 路径由 macAppExists 用 path.join 拼出，Windows 上分隔符是 `\`，这里同步构造。
    const existing = new Set([
      path.join('/Applications', 'iTerm.app'),
      path.join('/Users/tester', 'Applications', 'Ghostty.app'),
      path.join('/Applications', 'kitty.app'),
      path.join('/Applications', 'Alacritty.app'),
      path.join('/Applications', 'WezTerm.app'),
      path.join('/Applications', 'Warp.app'),
    ])
    let preference: ExternalTerminalPreset | undefined

    const launcher = createTerminalLauncher({
      platform: 'darwin',
      homeDir: '/Users/tester',
      getPreference: () => preference,
      getCustomCommand: () => undefined,
      pathExists: (p) => existing.has(p),
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    const info = launcher.detectOptions()
    expect(info.detected).toBe('Terminal')
    expect(info.options.find((o) => o.id === 'iterm')?.available).toBe(true)
    expect(info.options.find((o) => o.id === 'ghostty')?.available).toBe(true)

    await launcher.open('/tmp/proj')
    expect(spawned.at(-1)).toEqual({
      file: '/usr/bin/open',
      args: ['-a', 'Terminal', '/tmp/proj'],
      cwd: '/tmp/proj',
      waitForExit: true,
    })

    for (const [preset, expectedArgs] of [
      ['iterm', ['-a', 'iTerm', '/tmp/proj']],
      ['warp', ['-a', 'Warp', '/tmp/proj']],
      ['ghostty', ['-a', 'Ghostty', '/tmp/proj']],
      ['kitty', ['-a', 'kitty', '--args', '--directory', '/tmp/proj']],
      ['alacritty', ['-a', 'Alacritty', '--args', '--working-directory', '/tmp/proj']],
      ['wezterm', ['-a', 'WezTerm', '--args', 'start', '--cwd', '/tmp/proj']],
    ] as const) {
      preference = preset
      await launcher.open('/tmp/proj')
      expect(spawned.at(-1)?.args).toEqual(expectedArgs)
    }
  })

  it('throws terminal.not_found when selected macOS app is not installed', async () => {
    const launcher = createTerminalLauncher({
      platform: 'darwin',
      homeDir: '/Users/tester',
      getPreference: () => 'iterm',
      getCustomCommand: () => undefined,
      pathExists: () => false,
      spawnCommand: vi.fn(),
    })

    await expect(launcher.open('/tmp/proj')).rejects.toMatchObject({
      code: TerminalErrorCode.NotFound,
    })
  })

  it('marks third-party macOS presets unavailable when none is installed', async () => {
    const launcher = createTerminalLauncher({
      platform: 'darwin',
      homeDir: '/Users/tester',
      getPreference: () => undefined,
      getCustomCommand: () => undefined,
      pathExists: () => false,
      spawnCommand: async () => undefined,
    })

    const info = launcher.detectOptions()
    expect(info.detected).toBe('Terminal')
    for (const id of ['iterm', 'warp', 'ghostty', 'kitty', 'alacritty', 'wezterm'] as const) {
      expect(info.options.find((o) => o.id === id)?.available).toBe(false)
    }
  })
})

describe('createTerminalLauncher (Windows)', () => {
  it('prefers Windows Terminal, then PowerShell, then cmd', async () => {
    const spawned: SpawnCommand[] = []
    let preference: ExternalTerminalPreset | undefined
    const binaries = new Map<string, string>([
      ['pwsh.exe', 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'],
      ['alacritty.exe', 'C:\\Tools\\alacritty.exe'],
      ['wezterm-gui.exe', 'C:\\Tools\\wezterm-gui.exe'],
    ])
    const localAppData = 'C:\\Users\\tester\\AppData\\Local'
    const wtStorePath = path.join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe')

    const launcher = createTerminalLauncher({
      platform: 'win32',
      env: { LOCALAPPDATA: localAppData, ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
      getPreference: () => preference,
      getCustomCommand: () => undefined,
      pathExists: (p) => p === wtStorePath,
      findInPath: (bin) => binaries.get(bin),
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    const info = launcher.detectOptions()
    expect(info.detected).toBe('Windows Terminal')
    expect(info.options.find((o) => o.id === 'wt')?.available).toBe(true)

    await launcher.open('C:\\repo')
    expect(spawned.at(-1)).toEqual({
      file: wtStorePath,
      args: ['-d', 'C:\\repo'],
      cwd: 'C:\\repo',
    })

    preference = 'powershell'
    await launcher.open('C:\\repo')
    expect(spawned.at(-1)).toEqual({
      file: 'C:\\Program Files\\PowerShell\\7\\pwsh.exe',
      args: ['-NoExit'],
      cwd: 'C:\\repo',
    })

    preference = 'cmd'
    await launcher.open('C:\\repo')
    expect(spawned.at(-1)).toEqual({
      file: 'C:\\Windows\\System32\\cmd.exe',
      args: [],
      cwd: 'C:\\repo',
    })

    preference = 'alacritty'
    await launcher.open('C:\\repo')
    expect(spawned.at(-1)).toEqual({
      file: 'C:\\Tools\\alacritty.exe',
      args: ['--working-directory', 'C:\\repo'],
      cwd: 'C:\\repo',
    })

    preference = 'wezterm'
    await launcher.open('C:\\repo')
    expect(spawned.at(-1)).toEqual({
      file: 'C:\\Tools\\wezterm-gui.exe',
      args: ['start', '--cwd', 'C:\\repo'],
      cwd: 'C:\\repo',
    })
  })

  it('falls back to cmd.exe when no other Windows terminal is available', async () => {
    const spawned: SpawnCommand[] = []
    const launcher = createTerminalLauncher({
      platform: 'win32',
      env: {},
      getPreference: () => undefined,
      getCustomCommand: () => undefined,
      pathExists: () => false,
      findInPath: () => undefined,
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    expect(launcher.detectOptions().detected).toBe('Command Prompt')
    await launcher.open('C:\\repo')
    expect(spawned.at(-1)?.file).toBe('cmd.exe')
  })

  it('prefers wt.exe from PATH and tolerates a missing LOCALAPPDATA', async () => {
    const spawned: SpawnCommand[] = []
    const launcher = createTerminalLauncher({
      platform: 'win32',
      env: {},
      getPreference: () => undefined,
      getCustomCommand: () => undefined,
      pathExists: () => false,
      findInPath: (bin) => (bin === 'wt.exe' ? 'C:\\Tools\\wt.exe' : undefined),
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    expect(launcher.detectOptions().detected).toBe('Windows Terminal')
    await launcher.open('C:\\repo')
    expect(spawned.at(-1)).toEqual({
      file: 'C:\\Tools\\wt.exe',
      args: ['-d', 'C:\\repo'],
      cwd: 'C:\\repo',
    })
  })

  it('marks wt unavailable when neither PATH nor the store shortcut has it', async () => {
    const localAppData = 'C:\\Users\\tester\\AppData\\Local'
    const launcher = createTerminalLauncher({
      platform: 'win32',
      env: { LOCALAPPDATA: localAppData },
      getPreference: () => 'wt',
      getCustomCommand: () => undefined,
      pathExists: () => false,
      findInPath: () => undefined,
      spawnCommand: async () => undefined,
    })

    const wt = launcher.detectOptions().options.find((o) => o.id === 'wt')
    expect(wt?.available).toBe(false)
    await expect(launcher.open('C:\\repo')).rejects.toMatchObject({
      code: TerminalErrorCode.NotFound,
    })
  })
})

describe('createTerminalLauncher (Linux)', () => {
  it('detects available Linux terminals and builds commands', async () => {
    const spawned: SpawnCommand[] = []
    let preference: ExternalTerminalPreset | undefined
    const bins = new Map<string, string>([
      ['gnome-terminal', '/usr/bin/gnome-terminal'],
      ['konsole', '/usr/bin/konsole'],
      ['kitty', '/usr/bin/kitty'],
      ['alacritty', '/usr/bin/alacritty'],
      ['wezterm', '/usr/bin/wezterm'],
      ['ghostty', '/usr/bin/ghostty'],
      ['warp-terminal', '/usr/bin/warp-terminal'],
      ['xterm', '/usr/bin/xterm'],
    ])

    const launcher = createTerminalLauncher({
      platform: 'linux',
      getPreference: () => preference,
      getCustomCommand: () => undefined,
      findInPath: (bin) => bins.get(bin),
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    expect(launcher.detectOptions().detected).toBe('GNOME Terminal')

    for (const [preset, expectedFile, expectedArgs] of [
      ['auto', '/usr/bin/gnome-terminal', ['--working-directory=/work']],
      ['konsole', '/usr/bin/konsole', ['--workdir', '/work']],
      ['kitty', '/usr/bin/kitty', ['--directory', '/work']],
      ['alacritty', '/usr/bin/alacritty', ['--working-directory', '/work']],
      ['wezterm', '/usr/bin/wezterm', ['start', '--cwd', '/work']],
      ['ghostty', '/usr/bin/ghostty', ['--working-directory=/work']],
      ['warp', '/usr/bin/warp-terminal', ['/work']],
      ['xterm', '/usr/bin/xterm', []],
    ] as const) {
      preference = preset
      await launcher.open('/work')
      expect(spawned.at(-1)).toEqual({
        file: expectedFile,
        args: expectedArgs,
        cwd: '/work',
      })
    }
  })

  it('throws terminal.not_found when no Linux terminal is installed', async () => {
    const launcher = createTerminalLauncher({
      platform: 'linux',
      getPreference: () => 'auto',
      getCustomCommand: () => undefined,
      findInPath: () => undefined,
      spawnCommand: vi.fn(),
    })

    expect(launcher.detectOptions().detected).toBe('xterm')
    await expect(launcher.open('/work')).rejects.toMatchObject({
      code: TerminalErrorCode.NotFound,
    })
  })
})

describe('createTerminalLauncher (custom)', () => {
  it('substitutes {dir} placeholder and passes cwd', async () => {
    const spawned: SpawnCommand[] = []
    const launcher = createTerminalLauncher({
      platform: 'linux',
      getPreference: () => 'custom',
      getCustomCommand: () => 'my-term --cwd "{dir}" --title "Cairn"',
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    await launcher.open('/path/with space')
    expect(spawned).toEqual([
      {
        file: 'my-term',
        args: ['--cwd', '/path/with space', '--title', 'Cairn'],
        cwd: '/path/with space',
      },
    ])
  })

  it('throws terminal.invalid_command when custom command is empty', async () => {
    const launcher = createTerminalLauncher({
      platform: 'linux',
      getPreference: () => 'custom',
      getCustomCommand: () => '   ',
      spawnCommand: vi.fn(),
    })

    await expect(launcher.open('/work')).rejects.toMatchObject({
      code: TerminalErrorCode.InvalidCommand,
    })
  })

  it('treats an undefined custom template like an empty one and falls back to platform defaults', async () => {
    const spawned: SpawnCommand[] = []
    // 不传 platform/env/homeDir/pathExists/spawnCommand，走全部默认值分支。
    const launcher = createTerminalLauncher({
      getPreference: () => 'custom',
      getCustomCommand: () => undefined,
      spawnCommand: async (cmd) => {
        spawned.push(cmd)
      },
    })

    await expect(launcher.open('/work')).rejects.toMatchObject({
      code: TerminalErrorCode.InvalidCommand,
    })
    expect(spawned).toEqual([])

    // 默认注入下仍能探测当前平台的预设列表。
    const info = launcher.detectOptions()
    expect(info.options[0]?.id).toBe('auto')
    expect(info.options.at(-1)?.id).toBe('custom')
  })

  it('detects the platform default terminal without injected probes', async () => {
    // 不传 platform 与 findInPath：走 `platform ?? process.platform`、
    // `findInPath ?? defaultFindInPath` 与 `spawnCommand ?? defaultSpawnCommand` 默认分支。
    const launcher = createTerminalLauncher({
      getPreference: () => undefined,
      getCustomCommand: () => undefined,
    })

    const info = launcher.detectOptions()
    expect(info.options[0]?.id).toBe('auto')
    // auto 恒可用：macOS 的 Terminal、Windows 的 cmd、Linux 的 xterm 都兜底。
    expect(info.options[0]?.available).toBe(true)
    expect(info.detected).not.toBe('')
  })
})

describe('defaultSpawnCommand', () => {
  /** 透传到真实 spawn；每个用例开始前恢复默认。 */
  const passThrough = (...args: Parameters<typeof spawnState.impl>) => spawnState.impl(...args)

  it('resolves when waitForExit command exits with 0 and rejects on non-zero', async () => {
    spawnState.spawnMock.mockImplementation(passThrough)
    await expect(
      defaultSpawnCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: process.cwd(),
        waitForExit: true,
      }),
    ).resolves.toBeUndefined()

    await expect(
      defaultSpawnCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(2)'],
        cwd: process.cwd(),
        waitForExit: true,
      }),
    ).rejects.toMatchObject({
      code: TerminalErrorCode.LaunchFailed,
    })
  })

  it('resolves on detached spawn and maps ENOENT to terminal.not_found', async () => {
    spawnState.spawnMock.mockImplementation(passThrough)
    await expect(
      defaultSpawnCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: process.cwd(),
      }),
    ).resolves.toBeUndefined()

    await expect(
      defaultSpawnCommand({
        file: '/definitely-does-not-exist-cairn-terminal-bin',
        args: [],
        cwd: process.cwd(),
      }),
    ).rejects.toMatchObject({
      code: TerminalErrorCode.NotFound,
    })
  })

  it('ignores events after the promise already settled', async () => {
    spawnState.spawnMock.mockImplementation((...args: Parameters<typeof spawnState.impl>) => {
      const child = spawnState.impl(...args)
      // close(2) 先到，晚到的 error 不再改变结果（settled 早退）。
      queueMicrotask(() => {
        child.emit('close', 2, null)
        child.emit('error', Object.assign(new Error('late'), { code: 'EACCES' }))
      })
      return child
    })
    await expect(
      defaultSpawnCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(2)'],
        cwd: process.cwd(),
        waitForExit: true,
      }),
    ).rejects.toMatchObject({ code: TerminalErrorCode.LaunchFailed })
  })

  it('maps non-ENOENT spawn errors to terminal.launch_failed', async () => {
    spawnState.spawnMock.mockImplementation((...args: Parameters<typeof spawnState.impl>) => {
      const child = spawnState.impl(...args)
      queueMicrotask(() => {
        child.emit('error', Object.assign(new Error('denied'), { code: 'EACCES' }))
      })
      return child
    })
    await expect(
      defaultSpawnCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: process.cwd(),
      }),
    ).rejects.toMatchObject({ code: TerminalErrorCode.LaunchFailed })
  })

  it('reports an unknown exit code when close has no code', async () => {
    spawnState.spawnMock.mockImplementation((...args: Parameters<typeof spawnState.impl>) => {
      const child = spawnState.impl(...args)
      child.once('spawn', () => {
        child.emit('close', null, null)
      })
      return child
    })
    await expect(
      defaultSpawnCommand({
        file: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: process.cwd(),
        waitForExit: true,
      }),
    ).rejects.toMatchObject({ code: TerminalErrorCode.LaunchFailed })
  })
})

describe('defaultFindInPath', () => {
  it('finds executables in PATH and returns undefined when missing or PATH is empty', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'cairn-term-path-'))
    try {
      const bin = path.join(dir, 'my-term')
      const exe = path.join(dir, 'my-term.EXE')
      writeFileSync(bin, '#!/bin/sh\n')
      chmodSync(bin, 0o755)
      writeFileSync(exe, '')

      expect(defaultFindInPath('my-term', 'linux', {})).toBeUndefined()
      expect(defaultFindInPath('my-term', 'linux', { PATH: dir })).toBe(bin)
      expect(defaultFindInPath('missing-term', 'linux', { PATH: dir })).toBeUndefined()
      expect(defaultFindInPath('my-term', 'win32', { Path: dir, PATHEXT: '.EXE' })).toBe(exe)
      expect(defaultFindInPath('my-term.EXE', 'win32', { PATH: dir })).toBe(exe)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
