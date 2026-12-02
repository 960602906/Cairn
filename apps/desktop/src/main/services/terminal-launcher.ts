/**
 * 外部终端启动服务（ADR-0058）：探测当前平台可用的终端应用，并在指定目录拉起。
 *
 * 与 Agent 执行命令用的 shell（`shell-info.ts`）独立：这里只拉起用户的桌面终端窗口，
 * 不经过命令沙箱，不记入会话事件。所有进程启动均直接传递参数数组，不经由 shell 解析，
 * 避免目录路径中的特殊字符引发命令注入。
 */
import { spawn } from 'node:child_process'
import { accessSync, constants as fsConstants, existsSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  RpcError,
  type ExternalTerminalInfo,
  type ExternalTerminalOption,
  type ExternalTerminalPreset,
} from '@cairn/protocol'

export const TerminalErrorCode = {
  NotFound: 'terminal.not_found',
  InvalidCommand: 'terminal.invalid_command',
  LaunchFailed: 'terminal.launch_failed',
} as const

export interface SpawnCommand {
  readonly file: string
  readonly args: readonly string[]
  readonly cwd: string
  /** `true` 表示短命启动器（如 macOS `open`），需等待退出码以确认启动成功。 */
  readonly waitForExit?: boolean
}

export type CommandSpawner = (command: SpawnCommand) => Promise<void>

export interface TerminalLauncherOptions {
  readonly platform?: NodeJS.Platform
  readonly env?: NodeJS.ProcessEnv
  readonly homeDir?: string
  readonly getPreference: () => ExternalTerminalPreset | undefined
  readonly getCustomCommand: () => string | undefined
  /** 测试用：检查路径是否存在。 */
  readonly pathExists?: (filePath: string) => boolean
  /** 测试用：在 PATH 中查找可执行文件。 */
  readonly findInPath?: (binary: string) => string | undefined
  /** 测试用：替换进程启动。 */
  readonly spawnCommand?: CommandSpawner
}

export interface TerminalLauncher {
  detectOptions(): ExternalTerminalInfo
  open(directory: string): Promise<void>
}

interface PresetSpec {
  readonly id: Exclude<ExternalTerminalPreset, 'auto' | 'custom'>
  readonly label: string
  /** 不可用时返回 undefined。 */
  readonly buildCommand: (directory: string, ctx: DetectContext) => SpawnCommand | undefined
}

interface DetectContext {
  readonly platform: NodeJS.Platform
  readonly env: NodeJS.ProcessEnv
  readonly homeDir: string
  readonly pathExists: (filePath: string) => boolean
  readonly findInPath: (binary: string) => string | undefined
}

/**
 * 将自定义命令模板拆分为 `[executable, ...args]`；支持单引号、双引号及双引号内的反斜杠转义。
 * 空命令或未闭合的引号会抛出 `terminal.invalid_command`。
 */
export function splitCommandLine(input: string): [string, ...string[]] {
  const tokens: string[] = []
  let current = ''
  let quote: "'" | '"' | undefined
  let hasToken = false

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]!
    if (quote === "'") {
      if (ch === "'") {
        quote = undefined
      } else {
        current += ch
      }
      continue
    }
    if (quote === '"') {
      if (ch === '\\' && i + 1 < input.length) {
        const next = input[i + 1]!
        if (next === '"' || next === '\\') {
          current += next
          i += 1
          continue
        }
      }
      if (ch === '"') {
        quote = undefined
      } else {
        current += ch
      }
      continue
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current)
        current = ''
        hasToken = false
      }
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      hasToken = true
      continue
    }
    current += ch
    hasToken = true
  }

  if (quote !== undefined) {
    throw new RpcError(TerminalErrorCode.InvalidCommand)
  }
  if (hasToken) {
    tokens.push(current)
  }
  if (tokens.length === 0 || tokens[0] === '') {
    throw new RpcError(TerminalErrorCode.InvalidCommand)
  }
  return tokens as [string, ...string[]]
}

export function defaultFindInPath(
  binary: string,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
): string | undefined {
  const rawPath = env['PATH'] ?? env['Path'] ?? ''
  if (rawPath === '') return undefined
  const dirs = rawPath.split(path.delimiter).filter(Boolean)
  const exts =
    platform === 'win32'
      ? (env['PATHEXT'] ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : ['']
  const hasExt = platform === 'win32' && /\.[a-z0-9]+$/i.test(binary)

  for (const dir of dirs) {
    const candidates = hasExt ? [binary] : exts.map((ext) => `${binary}${ext}`)
    for (const name of candidates) {
      const full = path.join(dir, name)
      try {
        accessSync(full, platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK)
        return full
      } catch {
        // 继续尝试下一个候选路径
      }
    }
  }
  return undefined
}

function macAppExists(appBundle: string, ctx: DetectContext): boolean {
  return (
    ctx.pathExists(`/Applications/${appBundle}`) ||
    ctx.pathExists(`/System/Applications/Utilities/${appBundle}`) ||
    ctx.pathExists(path.join(ctx.homeDir, 'Applications', appBundle))
  )
}

function macOpenApp(
  appName: string,
  directory: string,
  extraArgs?: readonly string[],
): SpawnCommand {
  const args =
    extraArgs !== undefined ? ['-a', appName, '--args', ...extraArgs] : ['-a', appName, directory]
  return { file: '/usr/bin/open', args, cwd: directory, waitForExit: true }
}

const MAC_PRESETS: readonly PresetSpec[] = [
  {
    id: 'terminal',
    label: 'Terminal',
    buildCommand: (dir) => macOpenApp('Terminal', dir),
  },
  {
    id: 'iterm',
    label: 'iTerm2',
    buildCommand: (dir, ctx) =>
      macAppExists('iTerm.app', ctx) ? macOpenApp('iTerm', dir) : undefined,
  },
  {
    id: 'warp',
    label: 'Warp',
    buildCommand: (dir, ctx) =>
      macAppExists('Warp.app', ctx) ? macOpenApp('Warp', dir) : undefined,
  },
  {
    id: 'ghostty',
    label: 'Ghostty',
    buildCommand: (dir, ctx) =>
      macAppExists('Ghostty.app', ctx) ? macOpenApp('Ghostty', dir) : undefined,
  },
  {
    id: 'kitty',
    label: 'kitty',
    buildCommand: (dir, ctx) =>
      macAppExists('kitty.app', ctx) ? macOpenApp('kitty', dir, ['--directory', dir]) : undefined,
  },
  {
    id: 'alacritty',
    label: 'Alacritty',
    buildCommand: (dir, ctx) =>
      macAppExists('Alacritty.app', ctx)
        ? macOpenApp('Alacritty', dir, ['--working-directory', dir])
        : undefined,
  },
  {
    id: 'wezterm',
    label: 'WezTerm',
    buildCommand: (dir, ctx) =>
      macAppExists('WezTerm.app', ctx)
        ? macOpenApp('WezTerm', dir, ['start', '--cwd', dir])
        : undefined,
  },
]

function findWindowsTerminal(ctx: DetectContext): string | undefined {
  const inPath = ctx.findInPath('wt.exe')
  if (inPath) return inPath
  const localAppData = ctx.env['LOCALAPPDATA']
  if (localAppData) {
    const storePath = path.join(localAppData, 'Microsoft', 'WindowsApps', 'wt.exe')
    if (ctx.pathExists(storePath)) return storePath
  }
  return undefined
}

const WIN_PRESETS: readonly PresetSpec[] = [
  {
    id: 'wt',
    label: 'Windows Terminal',
    buildCommand: (dir, ctx) => {
      const exe = findWindowsTerminal(ctx)
      return exe ? { file: exe, args: ['-d', dir], cwd: dir } : undefined
    },
  },
  {
    id: 'powershell',
    label: 'PowerShell',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('pwsh.exe') ?? ctx.findInPath('powershell.exe')
      return exe ? { file: exe, args: ['-NoExit'], cwd: dir } : undefined
    },
  },
  {
    id: 'cmd',
    label: 'Command Prompt',
    buildCommand: (dir, ctx) => ({
      file: ctx.env['ComSpec'] || 'cmd.exe',
      args: [],
      cwd: dir,
    }),
  },
  {
    id: 'alacritty',
    label: 'Alacritty',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('alacritty.exe')
      return exe ? { file: exe, args: ['--working-directory', dir], cwd: dir } : undefined
    },
  },
  {
    id: 'wezterm',
    label: 'WezTerm',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('wezterm-gui.exe') ?? ctx.findInPath('wezterm.exe')
      return exe ? { file: exe, args: ['start', '--cwd', dir], cwd: dir } : undefined
    },
  },
]

const LINUX_PRESETS: readonly PresetSpec[] = [
  {
    id: 'gnome-terminal',
    label: 'GNOME Terminal',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('gnome-terminal')
      return exe ? { file: exe, args: [`--working-directory=${dir}`], cwd: dir } : undefined
    },
  },
  {
    id: 'konsole',
    label: 'Konsole',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('konsole')
      return exe ? { file: exe, args: ['--workdir', dir], cwd: dir } : undefined
    },
  },
  {
    id: 'kitty',
    label: 'kitty',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('kitty')
      return exe ? { file: exe, args: ['--directory', dir], cwd: dir } : undefined
    },
  },
  {
    id: 'alacritty',
    label: 'Alacritty',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('alacritty')
      return exe ? { file: exe, args: ['--working-directory', dir], cwd: dir } : undefined
    },
  },
  {
    id: 'wezterm',
    label: 'WezTerm',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('wezterm')
      return exe ? { file: exe, args: ['start', '--cwd', dir], cwd: dir } : undefined
    },
  },
  {
    id: 'ghostty',
    label: 'Ghostty',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('ghostty')
      return exe ? { file: exe, args: [`--working-directory=${dir}`], cwd: dir } : undefined
    },
  },
  {
    id: 'warp',
    label: 'Warp',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('warp-terminal')
      return exe ? { file: exe, args: [dir], cwd: dir } : undefined
    },
  },
  {
    id: 'xterm',
    label: 'xterm',
    buildCommand: (dir, ctx) => {
      const exe = ctx.findInPath('xterm')
      return exe ? { file: exe, args: [], cwd: dir } : undefined
    },
  },
]

function presetsForPlatform(platform: NodeJS.Platform): readonly PresetSpec[] {
  if (platform === 'darwin') return MAC_PRESETS
  if (platform === 'win32') return WIN_PRESETS
  return LINUX_PRESETS
}

export function defaultSpawnCommand(command: SpawnCommand): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    const finish = (error?: unknown) => {
      if (settled) return
      settled = true
      if (error !== undefined) reject(error)
      else resolve()
    }

    const child = spawn(command.file, [...command.args], {
      cwd: command.cwd,
      detached: !command.waitForExit,
      stdio: 'ignore',
      windowsHide: false,
    })

    child.once('error', (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') {
        finish(new RpcError(TerminalErrorCode.NotFound, { terminal: command.file }))
      } else {
        finish(
          new RpcError(TerminalErrorCode.LaunchFailed, {
            terminal: command.file,
            reason: error.message,
          }),
        )
      }
    })

    if (command.waitForExit) {
      child.once('close', (code) => {
        if (code === 0) {
          finish()
        } else {
          finish(
            new RpcError(TerminalErrorCode.LaunchFailed, {
              terminal: command.file,
              reason: `exit code ${code ?? 'unknown'}`,
            }),
          )
        }
      })
    } else {
      child.once('spawn', () => {
        child.unref()
        finish()
      })
    }
  })
}

export function createTerminalLauncher(options: TerminalLauncherOptions): TerminalLauncher {
  const platform = options.platform ?? process.platform
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pathExists = options.pathExists ?? existsSync
  const findInPath =
    options.findInPath ?? ((binary: string) => defaultFindInPath(binary, platform, env))
  const spawnCommand = options.spawnCommand ?? defaultSpawnCommand
  const ctx: DetectContext = { platform, env, homeDir, pathExists, findInPath }
  const presets = presetsForPlatform(platform)

  const detectAuto = (): PresetSpec | undefined =>
    presets.find((spec) => spec.buildCommand('', ctx) !== undefined)

  return {
    detectOptions(): ExternalTerminalInfo {
      const detected = detectAuto()
      const items: ExternalTerminalOption[] = [
        { id: 'auto', label: 'auto', available: true },
        ...presets.map((spec) => ({
          id: spec.id,
          label: spec.label,
          available: spec.buildCommand('', ctx) !== undefined,
        })),
        { id: 'custom', label: 'custom', available: true },
      ]
      return {
        detected: detected?.label ?? presets[presets.length - 1]!.label,
        options: items,
      }
    },

    async open(directory: string): Promise<void> {
      const preference = options.getPreference() ?? 'auto'
      if (preference === 'custom') {
        const template = options.getCustomCommand()?.trim() ?? ''
        const [file, ...rawArgs] = splitCommandLine(template)
        const args = rawArgs.map((arg) => arg.replaceAll('{dir}', directory))
        await spawnCommand({ file, args, cwd: directory })
        return
      }

      const spec =
        preference === 'auto' ? detectAuto() : presets.find((item) => item.id === preference)
      const command = spec?.buildCommand(directory, ctx)
      if (!command) {
        throw new RpcError(TerminalErrorCode.NotFound, {
          terminal: spec?.label ?? preference,
        })
      }
      await spawnCommand(command)
    },
  }
}
