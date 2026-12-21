/** 诊断服务装配（从 startup.ts 拆出）。 */
import type { App } from 'electron'
import { createAppDiagnostics } from './app-diagnostics.js'

type DiagnosticsOptions = Parameters<typeof createAppDiagnostics>[0]

export function createStartupDiagnostics(
  options: {
    readonly app: App
    readonly hardwareAccelerationSetting: () => boolean | undefined
  } & Omit<DiagnosticsOptions, 'hardwareAcceleration'>,
): ReturnType<typeof createAppDiagnostics> {
  const { app, hardwareAccelerationSetting, ...rest } = options
  return createAppDiagnostics({
    ...rest,
    hardwareAcceleration:
      app.isHardwareAccelerationEnabled() && hardwareAccelerationSetting() !== false,
  })
}
