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
    const existing = new Set([
      '/Applications/iTerm.app',
      '/Users/tester/Applications/Ghostty.app',
      '/Applications/kitty.app',
      '/Applications/Alacritty.app',
      '/Applications/WezTerm.app',
      '/Applications/Warp.app',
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
})

describe('defaultSpawnCommand', () => {
  it('resolves when waitForExit command exits with 0 and rejects on non-zero', async () => {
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
