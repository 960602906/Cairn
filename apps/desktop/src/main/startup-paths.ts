/**
 * 启动时的路径、数据库与 Git 探测（从 `startup.ts` 拆出）。
 */
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { app, dialog } from 'electron'
import { defaultLinuxSandboxPath } from '@cairn/shell'
import { bundledRipgrepPath } from '@cairn/tools'
import { BUILTIN_CODER_ID } from '@cairn/core'
import { mainT } from './main-i18n.js'
import type { RunDefaults } from './services/session-manager.js'
import { createGitLocator } from './services/git-locator.js'
import { requiredDirectories, resolveAppPaths } from './app-paths.js'
import type { NavigationPolicy } from './security.js'
import { recordTrustedRoot, trustedRootsFromEnv } from './services/trusted-paths.js'
import { openStorageWithRecovery } from './storage-recovery.js'
import { mark } from './startup-trace.js'

export async function createStartupPaths() {
  const paths = resolveAppPaths({
    appData: app.getPath('appData'),
    dev: !app.isPackaged,
    env: process.env,
  })
  // 端到端测试的启动器把本次运行的数据目录声明为可信根，用例的工作区都建在它下面（P1-2）。
  for (const root of trustedRootsFromEnv(process.env)) recordTrustedRoot(root)
  mark('paths_resolved')
  for (const dir of requiredDirectories(paths)) mkdirSync(dir, { recursive: true })
  mark('paths_ready')

  /**
   * 检查点使用的 Git（M5-03）：本机优先，其次随包 MinGit。整个进程只探测一次，
   * 检查点、改动集、隔离工作区与宿主共用同一结果。
   */
  // 探测会 spawn 一次 `<git> --version`：先发起，等数据库打开之后再取结果，两段耗时重叠。
  const locatingGit = createGitLocator({
    bundledDir: app.isPackaged
      ? join(process.resourcesPath, 'git')
      : join(import.meta.dirname, '../../resources/git'),
    env: process.env,
  }).locate()
  // 打开数据库是同步的：先开库，再取 Git 探测结果，让子进程探测与建库/迁移重叠。
  // P2-11：读回的事件坏行记录诊断。日志服务在下面才接上，先用晚绑定的引用，之后转进文件日志。
  let invalidEventReport: (problem: string) => void = (problem) => console.error('[cairn]', problem)
  const recoveryLocale = app.getLocale().toLowerCase().startsWith('zh') ? 'zh-CN' : 'en-US'
  const storage = openStorageWithRecovery({
    databaseFile: paths.database,
    updateBackupsDir: paths.updateBackups,
    onInvalidEvent: (sessionId, seq, problem) =>
      invalidEventReport(`invalid persisted event skipped (${sessionId}#${seq}): ${problem}`),
    log: (message) => invalidEventReport(message),
    dialog: {
      showMessageBoxSync: (opts) =>
        dialog.showMessageBoxSync({
          ...opts,
          buttons: [...opts.buttons],
        }),
      showOpenDialogSync: (opts) =>
        dialog.showOpenDialogSync({
          ...opts,
          properties: [...opts.properties],
        }),
      showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    },
    messages: {
      title: mainT(recoveryLocale, 'storageRecovery.title'),
      corruptMessage: mainT(recoveryLocale, 'storageRecovery.corruptMessage'),
      schemaTooNewMessage: (version, supported) =>
        mainT(recoveryLocale, 'storageRecovery.schemaTooNewMessage', { version, supported }),
      migrationFailedMessage: mainT(recoveryLocale, 'storageRecovery.migrationFailedMessage'),
      detail: (params) => mainT(recoveryLocale, 'storageRecovery.detail', params),
      noBackup: mainT(recoveryLocale, 'storageRecovery.noBackup'),
      restoreLatest: mainT(recoveryLocale, 'storageRecovery.restoreLatest'),
      chooseBackup: mainT(recoveryLocale, 'storageRecovery.chooseBackup'),
      resetEmpty: mainT(recoveryLocale, 'storageRecovery.resetEmpty'),
      quit: mainT(recoveryLocale, 'storageRecovery.quit'),
      confirmResetTitle: mainT(recoveryLocale, 'storageRecovery.confirmResetTitle'),
      confirmResetDetail: (quarantinePath) =>
        mainT(recoveryLocale, 'storageRecovery.confirmResetDetail', { quarantinePath }),
      confirmResetOk: mainT(recoveryLocale, 'storageRecovery.confirmResetOk'),
      cancel: mainT(recoveryLocale, 'storageRecovery.cancel'),
      invalidBackupTitle: mainT(recoveryLocale, 'storageRecovery.invalidBackupTitle'),
      invalidBackupDetail: mainT(recoveryLocale, 'storageRecovery.invalidBackupDetail'),
    },
    exit: (code) => app.exit(code),
  })
  mark('storage_open')
  const gitLocation = await locatingGit
  mark('git_located')
  /** 交给 `openShadowRepo` 与工作区服务的 Git 参数；不可用时为空（回退到 PATH 中的 `git`）。 */
  const gitOptions: { gitBinary?: string; gitEnv?: Readonly<Record<string, string>> } =
    gitLocation.available
      ? {
          gitBinary: gitLocation.binary,
          ...(gitLocation.env ? { gitEnv: gitLocation.env } : {}),
        }
      : {}

  /** 克隆仓库沿用用户的 Git 环境（凭据助手、SSH），只去掉继承的 `GIT_*` 并禁止交互提示。 */
  function cloneGitEnvironment(): Record<string, string> {
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !/^GIT_/i.test(key)) env[key] = value
    }
    return {
      ...env,
      ...gitOptions.gitEnv,
      GIT_TERMINAL_PROMPT: '0',
      LC_ALL: 'C',
    }
  }

  const rendererFile = join(import.meta.dirname, '../renderer/index.html')
  const fallbackFile = join(paths.session, 'fallback.html')
  /** 随应用打包的 ripgrep：构建时复制到 `out/bin/`（electron.vite.config.ts）。 */
  const ripgrepPath = bundledRipgrepPath(join(import.meta.dirname, '../bin'))
  /** 随应用打包的 Linux 沙箱包装器（ADR-0054）：与 ripgrep 同目录，asar 内自动解包。 */
  const linuxSandboxPath = defaultLinuxSandboxPath(join(import.meta.dirname, '../bin'))
  const devServerUrl = app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']
  const navigationPolicy: NavigationPolicy = {
    rendererUrl: pathToFileURL(rendererFile).href,
    devServerUrl,
    fallbackUrl: pathToFileURL(fallbackFile).href,
  }

  /** M0 使用 FakeRuntime；模型与 Agent 配置在 M1 接入设置。 */
  const RUN_DEFAULTS: RunDefaults = {
    agent: { id: BUILTIN_CODER_ID, version: 1 },
    model: { providerId: 'fake', modelId: 'fake' },
    mode: 'interactive',
    // 默认不限步数、时长与工具失败次数，长任务可以跑一整晚（2026-11-07）；自定义 Agent 可以自己设限额
    limits: {},
  }
  /** 退出时等待宿主结束的上限。 */
  const SHUTDOWN_TIMEOUT_MS = 5_000

  return {
    runDefaults: RUN_DEFAULTS,
    shutdownTimeoutMs: SHUTDOWN_TIMEOUT_MS,
    paths,
    storage,
    gitLocation,
    gitOptions,
    cloneGitEnvironment,
    rendererFile,
    fallbackFile,
    ripgrepPath,
    linuxSandboxPath,
    devServerUrl,
    navigationPolicy,
    setInvalidEventReport: (report: (problem: string) => void) => {
      invalidEventReport = report
    },
  }
}
