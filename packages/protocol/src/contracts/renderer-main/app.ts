import { z } from 'zod'
import { AppInfo, AppLicenses } from '../../app-info.js'
import { SandboxStatus } from '../../sandbox.js'
import { UpdateStatus } from '../../update.js'

export const DiagnosticsExportResult = z.object({
  cancelled: z.boolean(),
  /** 保存成功时的完整路径；`cancelled` 时不出现。 */
  path: z.string().optional(),
  bytes: z.number().int().nonnegative().optional(),
})
export type DiagnosticsExportResult = z.infer<typeof DiagnosticsExportResult>

export const SafeModeReason = z.enum(['manual', 'crash_loop'])
export type SafeModeReason = z.infer<typeof SafeModeReason>

export const SafeModeStatus = z.object({
  enabled: z.boolean(),
  reason: SafeModeReason.optional(),
  recentCrashCount: z.number().int().nonnegative(),
  disabledServices: z.array(z.string()),
})
export type SafeModeStatus = z.infer<typeof SafeModeStatus>

export const appRequests = {
  /** 应用版本、通道与构建信息（M5-01）。 */
  'app.info': {
    params: z.object({}),
    result: AppInfo,
  },
  /** 随包的第三方许可声明（M5-07）：关于页的许可入口按需读取。 */
  'app.licenses': {
    params: z.object({}),
    result: AppLicenses,
  },
  /** 命令沙箱的当前配置与能力（M5-05）：设置页与诊断入口使用。 */
  'sandbox.status': {
    params: z.object({}),
    result: SandboxStatus,
  },
  /** 自动更新的当前状态（M5-06）。 */
  'update.status': {
    params: z.object({}),
    result: UpdateStatus,
  },
  /**
   * 检查更新（M5-06）：`force` 为 true 时忽略用户跳过的版本与自动检查开关。
   * 更新被禁用时返回 `phase: 'disabled'`，不抛错。
   */
  'update.check': {
    params: z.object({ force: z.boolean().optional() }),
    result: UpdateStatus,
  },
  /** 下载可用更新（M5-06）：校验失败会删除临时包并返回错误状态。 */
  'update.download': {
    params: z.object({}),
    result: UpdateStatus,
  },
  /**
   * 安装已下载的更新并重启（M5-06）。有运行中会话、待审批或检查点恢复时拒绝；
   * 安装前备份数据库、设置与凭据元数据。
   */
  'update.install': {
    params: z.object({}),
    result: UpdateStatus,
  },
  /** 取消正在进行的下载（M5-06）；其他状态下不改变状态。 */
  'update.cancel': {
    params: z.object({}),
    result: UpdateStatus,
  },
  /**
   * 导出诊断包（M11-08）：主进程组装脱敏后的 zip 并弹出保存对话框。
   * 长耗时操作，渲染层调用时传 `timeoutMs: 0`。
   */
  'app.exportDiagnostics': {
    params: z.object({ includeLogs: z.boolean().optional() }),
    result: DiagnosticsExportResult,
  },
  /** 打开最近一次诊断包所在文件夹。 */
  'app.revealDiagnostics': {
    params: z.object({}),
    result: z.object({}),
  },
  /** 加载失败 / 渲染崩溃兜底页的受控动作（M12-01）。 */
  'app.fallbackAction': {
    params: z.object({
      action: z.enum(['retry', 'openLogs', 'openData']),
    }),
    result: z.object({}),
  },
  /** 安全模式状态（M12-02）。 */
  'app.safeMode': {
    params: z.object({}),
    result: SafeModeStatus,
  },
  /** 退出安全模式并重启（M12-02）：清除崩溃计数，去掉 `--safe-mode` / `CAIRN_SAFE_MODE` 后重启。 */
  'app.exitSafeMode': {
    params: z.object({}),
    result: z.object({}),
  },
}

export const appEvents = {
  /** 自动更新状态变化（M5-06）；界面据此刷新更新设置与提示。 */
  'update.status': UpdateStatus,
  /** 从应用菜单「帮助 → 导出诊断信息…」触发关于页弹窗（M11-08）。 */
  'app.exportDiagnosticsRequested': z.object({}),
}
