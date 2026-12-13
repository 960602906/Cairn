/**
 * 窗口就绪后的收尾：恢复中断运行、启动后台服务、休眠唤醒与活动窗口策略。
 */
/* eslint-disable @typescript-eslint/no-explicit-any -- 启动接线的依赖种类多，类型在 startup.ts 处已确定 */
import { app, powerMonitor, BrowserWindow } from 'electron'
import { isSmokeRun } from './smoke.js'
import { mark } from './startup-trace.js'
import {} from './runtime-metrics.js'

export function completeStartup(deps: { readonly [key: string]: any }): void {
  const {
    createWindow,
    goals,
    mcp,
    quitGuard,
    reportError,
    schedule,
    sessions,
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
  void mcp.initialize()
  updates.start()
  schedule.start()
  powerMonitor.on('resume', () => {
    schedule.wake()
    // 休眠可能让远程 MCP 的 HTTP 会话失效；已连接状态不会自动发现，主动补连一次。
    void mcp.reconnectDisconnected().catch(reportError)
  })
  if (isSmokeRun(process.env)) startSmoke(window)
  app.on('activate', () => {
    if (quitGuard.shouldCreateOnActivate(BrowserWindow.getAllWindows().length)) createWindow()
  })
}
