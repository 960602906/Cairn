import { z } from 'zod'
import { AppInfo, AppLicenses } from '../../app-info.js'
import { SandboxStatus } from '../../sandbox.js'
import { UpdateStatus } from '../../update.js'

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
}

export const appEvents = {
  /** 自动更新状态变化（M5-06）；界面据此刷新更新设置与提示。 */
  'update.status': UpdateStatus,
}
