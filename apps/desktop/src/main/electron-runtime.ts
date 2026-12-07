/**
 * Electron 命令行开关（启动最早期，`app.ready` 之前）。
 *
 * 生产包默认启用 GPU 硬件加速：macOS Retina / 120Hz ProMotion 与 Windows 高分屏上，滚动、合成与
 * 模糊都依赖 GPU。只有以下情况关闭（`--disable-gpu` + `--disable-software-rasterizer`）：
 *
 * - 用户在「设置 → 通用」里关掉“硬件加速”（`settings.json` 的 `hardwareAcceleration: false`）；
 * - CI 或无头环境（`CI`、`CAIRN_HEADLESS=1`、Linux 上没有 `DISPLAY` / `WAYLAND_DISPLAY`），
 *   这些环境通常没有可用驱动或显示服务；
 * - 显式诊断开关 `CAIRN_ENABLE_GPU=0`；反过来 `CAIRN_ENABLE_GPU=1` 优先于设置与环境判断。
 */
import { readFileSync } from 'node:fs'

export type CommandLineLike = {
  appendSwitch: (switchName: string) => void
}

export interface ElectronRuntimeOptions {
  /** `settings.json` 中的“硬件加速”；省略表示默认开启。 */
  readonly hardwareAcceleration?: boolean
  readonly platform?: NodeJS.Platform
}

const NON_CI_VALUES = new Set(['', '0', 'false'])

/** CI 与无头环境：没有可用的显示服务或 GPU 驱动。 */
export function isHeadlessRuntime(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): boolean {
  if (env['CAIRN_HEADLESS'] === '1') return true
  const ci = env['CI']
  if (ci !== undefined && !NON_CI_VALUES.has(ci.trim().toLowerCase())) return true
  // Linux 上容器、SSH 与无桌面会话没有显示变量；macOS / Windows 不按变量判断。
  return platform === 'linux' && !env['DISPLAY'] && !env['WAYLAND_DISPLAY']
}

/**
 * 读取设置文件里的“硬件加速”。文件不存在、不是 JSON 或字段无效时按默认（开启）处理；
 * 只有显式的 `false` 才关闭。
 */
export function readHardwareAcceleration(file: string): boolean | undefined {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return undefined
  }
  try {
    const value: unknown = JSON.parse(text)
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
    return (value as Record<string, unknown>)['hardwareAcceleration'] === false ? false : undefined
  } catch {
    return undefined
  }
}

export function configureElectronRuntime(
  env: NodeJS.ProcessEnv = process.env,
  commandLine: CommandLineLike = { appendSwitch: () => undefined },
  options: ElectronRuntimeOptions = {},
): void {
  const override = env['CAIRN_ENABLE_GPU']
  const enabled =
    override === '1'
      ? true
      : override === '0'
        ? false
        : (options.hardwareAcceleration ?? true) &&
          !isHeadlessRuntime(env, options.platform ?? process.platform)

  if (enabled) return

  for (const switchName of ['disable-gpu', 'disable-software-rasterizer']) {
    commandLine.appendSwitch(switchName)
  }
}
