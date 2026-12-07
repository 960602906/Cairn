/**
 * 登录 Shell 的 PATH（macOS / Linux 从 Finder / Dock / 桌面启动器打开时）。
 *
 * GUI 启动的应用只继承一个很短的 `PATH`（macOS 上是 `/usr/bin:/bin:/usr/sbin:/sbin`），不读取
 * `~/.zprofile`、`~/.bash_profile`。Homebrew、nvm、fnm、mise、cargo、pyenv 装在这些目录下的
 * `node`、`pnpm`、`npx`、`uvx`、`python` 于是全部找不到；命令执行器又刻意跳过用户配置
 * （`zsh -f` / `bash --noprofile`），所以不能指望 shell 自己补。
 *
 * 启动最早期问一次登录 Shell 要环境（`-ilc env`），把它的 `PATH` 合并进 `process.env` 后再加载
 * 其余启动模块；MCP 客户端、Git 与命令执行都继承同一个 `PATH`。
 *
 * 不做的事情：不读取或复制其它环境变量（避免把密钥带进子进程），不改写 `SHELL`。
 * 测试与自动化（`CI`、`CAIRN_USER_DATA_DIR`）跳过，避免依赖开发机的 shell 配置。
 */

import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import nodePath from 'node:path'

/** 登录 Shell 启动可能很慢（插件、版本管理器）；超时就放弃，不让应用卡在启动页。 */
const PROBE_TIMEOUT_MS = 3_000
const PROBE_MAX_BUFFER = 4 * 1024 * 1024

export interface LoginShellPathOptions {
  readonly env?: NodeJS.ProcessEnv
  readonly platform?: NodeJS.Platform
  /** 测试用：读取登录 Shell 的 `PATH`。默认执行 `<shell> -ilc env`。 */
  readonly probe?: (shell: string) => string | undefined
  /** 测试用：判断可执行文件是否存在。 */
  readonly exists?: (file: string) => boolean
}

/** 是否需要在当前环境补齐 PATH。 */
export function shouldProbeLoginShell(env: NodeJS.ProcessEnv, platform: NodeJS.Platform): boolean {
  if (platform !== 'darwin' && platform !== 'linux') return false
  if (env['CAIRN_DISABLE_LOGIN_SHELL_PATH'] === '1') return false
  const ci = env['CI']?.trim().toLowerCase()
  if (ci !== undefined && ci !== '' && ci !== '0' && ci !== 'false') return false
  // 冒烟 / 端到端测试用临时数据目录：不能受开发机 shell 配置影响。
  if ((env['CAIRN_USER_DATA_DIR'] ?? '').trim() !== '') return false
  return true
}

/** 登录 Shell 候选：`$SHELL` 优先（必须是绝对路径），否则按平台常见位置。 */
export function loginShellCandidates(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): readonly string[] {
  const configured = env['SHELL']?.trim()
  const fallback =
    platform === 'darwin' ? ['/bin/zsh', '/bin/bash', '/bin/sh'] : ['/bin/bash', '/bin/sh']
  return [
    ...(configured !== undefined && nodePath.posix.isAbsolute(configured) ? [configured] : []),
    ...fallback,
  ]
}

const defaultProbe = (shell: string): string | undefined => {
  try {
    const output = execFileSync(shell, ['-ilc', 'env'], {
      timeout: PROBE_TIMEOUT_MS,
      maxBuffer: PROBE_MAX_BUFFER,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8',
    })
    // 插件可能往 stdout 打印启动信息：只认 `PATH=` 开头的行，取最后一条（即当前环境）。
    const lines = output.split(/\r?\n/)
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      const line = lines[index]!
      if (line.startsWith('PATH=')) return line.slice('PATH='.length)
    }
    return undefined
  } catch {
    return undefined
  }
}

/**
 * 合并登录 Shell 与继承的 PATH：登录 Shell 的条目优先（与终端里一致），去掉空段、`.` 与相对路径，
 * 相同目录只保留第一次出现的位置。
 */
export function mergeLoginPath(inherited: string | undefined, login: string | undefined): string {
  const seen = new Set<string>()
  const merged: string[] = []
  for (const segment of [...(login?.split(':') ?? []), ...(inherited?.split(':') ?? [])]) {
    if (segment === '' || segment === '.' || !nodePath.posix.isAbsolute(segment)) continue
    if (seen.has(segment)) continue
    seen.add(segment)
    merged.push(segment)
  }
  return merged.join(':')
}

/**
 * 把登录 Shell 的 PATH 合并进 `env`；返回合并后的 PATH，未改动的返回 undefined。
 * 找不到可用的登录 Shell、探测失败或结果没有新增目录时保持原样。
 */
export function ensureLoginShellPath(options: LoginShellPathOptions = {}): string | undefined {
  const env = options.env ?? process.env
  const platform = options.platform ?? process.platform
  if (!shouldProbeLoginShell(env, platform)) return undefined
  const exists = options.exists ?? existsSync
  const shell = loginShellCandidates(env, platform).find((candidate) => exists(candidate))
  if (shell === undefined) return undefined
  const login = (options.probe ?? defaultProbe)(shell)
  if (login === undefined) return undefined
  const merged = mergeLoginPath(env['PATH'], login)
  if (merged === '' || merged === env['PATH']) return undefined
  env['PATH'] = merged
  return merged
}
