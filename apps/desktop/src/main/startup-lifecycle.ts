/**
 * 窗口就绪后的收尾：恢复中断运行、启动后台服务、休眠唤醒与活动窗口策略。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多，类型在 startup.ts 处已确定 */
import { app, powerMonitor, BrowserWindow, Menu } from 'electron'
import { macApplicationMenu, shouldInstallApplicationMenu } from './app-menu.js'
import { mainT } from './main-i18n.js'
import {
  SAFE_MODE_ENV,
  SAFE_MODE_STABLE_MS,
  stripSafeModeArgs,
  type SafeModeController,
} from './safe-mode.js'
import { isSmokeRun } from './smoke.js'
import { mark } from './startup-trace.js'
import {} from './runtime-metrics.js'

export function installAppMenu(locale: 'zh-CN' | 'en-US', onExportDiagnostics: () => void): void {
  if (!shouldInstallApplicationMenu()) return
  Menu.setApplicationMenu(
    Menu.buildFromTemplate(
      macApplicationMenu(onExportDiagnostics, mainT(locale, 'menu.exportDiagnostics')),
    ),
  )
}

export function exitSafeModeAndRelaunch(safeMode: SafeModeController): void {
  safeMode.clearHistory()
  delete process.env[SAFE_MODE_ENV]
  app.relaunch({ args: stripSafeModeArgs(process.argv.slice(1)) })
  app.exit(0)
}

export function completeStartup(deps: { readonly [key: string]: any }): void {
  const {
    createWindow,
    goals,
    mcp,
    onStableRun,
    quitGuard,
    reportError,
    safeModeEnabled,
    schedule,
    channelWiring,
    sessions,
    stableRunMs,
    startSmoke,
    updates,
    window,
  } = deps

  /**
   * 恢复上次未结束的运行。放在窗口创建之后：`loadURL` 已异步启动渲染进程，重放与首屏加载
   * 在不同进程并行；本调用仍在同一 tick 完成，早于任何 IPC 处理，因此会话列表不会短暂显示 running。
   */
  try {
    sessions.recoverInterrupted()
  } catch (error) {
    reportError(error)
  }
  // 恢复之后再订阅并扫描：启动扫描把仍 active 的目标暂停为 restart，不自动续跑。
  void goals?.start().catch(reportError)
  mark('recovery_done')
  if (!safeModeEnabled) {
    void mcp.initialize()
    updates.start()
    schedule.start()
    channelWiring?.start()
    if (onStableRun) {
      const timer = setTimeout(() => {
        onStableRun()
      }, stableRunMs ?? SAFE_MODE_STABLE_MS)
      timer.unref?.()
    }
  }
  powerMonitor.on('resume', () => {
    if (safeModeEnabled) return
    schedule.wake()
    // 休眠可能让远程 MCP 的 HTTP 会话失效；已连接状态不会自动发现，主动补连一次。
    void mcp.reconnectDisconnected().catch(reportError)
  })
  if (isSmokeRun(process.env)) startSmoke(window)
  app.on('activate', () => {
    if (quitGuard.shouldCreateOnActivate(BrowserWindow.getAllWindows().length)) createWindow()
  })
}

export function registerBeforeQuit(deps: { readonly [key: string]: any }): void {
  const {
    activityNotifier,
    artifacts,
    briefs,
    commandService,
    sandbox,
    compaction,
    disposeHost,
    gateway,
    goals,
    mcp,
    memoryExtract,
    memoryMaintenance,
    quitGuard,
    reportError,
    safeMode,
    channelWiring,
    schedule,
    sessions,
    shutdownTimeoutMs,
    storage,
    terminalService,
    titles,
    updates,
  } = deps
  let servicesClosed = false
  app.on('before-quit', (event) => {
    quitGuard.begin()
    if (servicesClosed) return
    event.preventDefault()
    servicesClosed = true
    titles.stop()
    briefs.stop()
    memoryExtract.stop()
    memoryMaintenance?.stop()
    compaction.stop()
    goals?.stop()
    activityNotifier.close()
    artifacts.dispose()
    gateway.close()
    channelWiring?.stop()
    schedule.stop()
    updates.stop()
    void mcp.close()
    disposeHost()
    safeMode.markCleanExit()
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, shutdownTimeoutMs))
    void Promise.race([
      Promise.all([
        sessions.shutdown(),
        commandService.shutdown(),
        terminalService.shutdown(),
        sandbox?.shutdown?.() ?? Promise.resolve(),
      ]),
      timeout,
    ])
      .catch(reportError)
      .finally(() => {
        storage.close()
        app.quit()
      })
  })
}
