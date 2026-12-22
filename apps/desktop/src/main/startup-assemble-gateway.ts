/** 渲染进程网关、诊断与通道接线的装配（从 `startup.ts` 拆出）。 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多 */
import { shell } from 'electron'
import type { ScheduledTaskRecord, ScheduledTaskRunRecord } from '@cairn/storage'
import { collectDiagnosticsStorageStats } from './app-diagnostics.js'
import { createStartupDiagnostics } from './startup-diagnostics.js'
import type { StartupChannelWiringOptions } from './startup-channel-wiring.js'
import { installStartupGatewayWithChannelWiring, type StartupGatewayDeps } from './startup-gateway.js'

export type GatewayServiceDeps = Omit<
  StartupGatewayDeps,
  'diagnostics' | 'onFallbackAction' | 'getSafeMode' | 'onExitSafeMode'
>

export function installProductionGateway(assembly: {
  readonly gatewayDeps: Omit<StartupGatewayDeps, 'diagnostics'>
  readonly diagnosticsInput: Parameters<typeof createStartupDiagnostics>[0]
  readonly scheduleChannelFinishedRef: {
    notify?: (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => void
  }
  readonly scheduleNotifierRef: { openSession?: (sessionId: string) => void }
  readonly wiring: Omit<StartupChannelWiringOptions, 'channels' | 'remoteBroker'>
  readonly paths: { readonly root: string; readonly logs: string }
}) {
  const diagnostics = createStartupDiagnostics(assembly.diagnosticsInput)
  return installStartupGatewayWithChannelWiring({
    gatewayDeps: {
      ...assembly.gatewayDeps,
      onFallbackAction: (action: 'retry' | 'openLogs' | 'openData') =>
        action === 'retry'
          ? assembly.gatewayDeps.onFallbackAction('retry')
          : void shell.openPath(action === 'openLogs' ? assembly.paths.logs : assembly.paths.root),
      diagnostics,
    },
    scheduleChannelFinishedRef: assembly.scheduleChannelFinishedRef,
    scheduleNotifierRef: assembly.scheduleNotifierRef,
    wiring: assembly.wiring,
  })
}