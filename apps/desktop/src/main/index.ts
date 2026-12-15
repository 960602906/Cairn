/**
 * 主进程入口（M5-01，ADR-0035）：只做应用身份与单实例裁决，然后加载 `startup.ts`。
 *
 * 顺序是硬约束：先确定数据目录 → 设置 AppUserModelID → 取得单实例锁。第二实例不加载启动模块，
 * 因此不会创建窗口，也不会打开 SQLite 数据库。启动模块在锁内动态导入，避免模块级副作用先于锁执行。
 */
import { homedir } from 'node:os'
import { app, crashReporter, dialog, protocol } from 'electron'
import { resolveAppPaths } from './app-paths.js'
import { appUserModelId } from './app-identity.js'
import { configureElectronRuntime, readHardwareAcceleration } from './electron-runtime.js'
import { createFatalHandler, installGlobalErrorHandlers } from './fatal-handler.js'
import { ensureLoginShellPath } from './login-shell-path.js'
import { registerSandboxProtocol } from './sandbox-protocol.js'
import { initSafeMode, setActiveSafeMode } from './safe-mode.js'
import { configureStartupTrace, mark, shouldTraceStartup } from './startup-trace.js'

configureStartupTrace(shouldTraceStartup(process.env, app.isPackaged))
mark('process_start')

const paths = resolveAppPaths({
  appData: app.getPath('appData'),
  dev: !app.isPackaged,
  env: process.env,
})

// 设置文件要在创建窗口之前读：`--disable-gpu` 只能在 `ready` 之前追加；安全模式同样强制关闭 GPU。
const hardwareAcceleration = readHardwareAcceleration(paths.settings)
const safeModePreview = initSafeMode({
  file: paths.crashState,
  argv: process.argv,
  env: process.env,
  readOnly: true,
})
configureElectronRuntime(
  process.env,
  app.commandLine,
  hardwareAcceleration === false || safeModePreview.status().enabled
    ? { hardwareAcceleration: false }
    : {},
)

// Finder / Dock / 桌面启动器不会读取登录 Shell 配置：在加载其余启动模块前补齐 PATH，
// 让命令执行、MCP 与 Git 都能找到 Homebrew / nvm / fnm / mise / pyenv 下的可执行文件。
ensureLoginShellPath()

// 注册离线受控沙箱协议，用于对话内嵌交互设计稿与 HTML 产物预览（iframe sandbox="allow-scripts"）。
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cairn-sandbox',
    privileges: { standard: true, secure: true, supportFetchAPI: false },
  },
])

void app.whenReady().then(registerSandboxProtocol)

// 单实例锁按 userData 区分：开发版与安装版、以及不同 CAIRN_USER_DATA_DIR 互不干扰。
app.setPath('userData', paths.root)
app.setPath('sessionData', paths.session)
app.setAppUserModelId(appUserModelId(app.isPackaged))

// M12-01：本地崩溃转储仅落盘，绝不上传。
try {
  crashReporter.start({ uploadToServer: false })
} catch {
  // 部分无桌面或测试环境不支持 crashpad，不阻塞主进程启动
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  mark('lock_acquired')
  const safeMode = initSafeMode({
    file: paths.crashState,
    argv: process.argv,
    env: process.env,
  })
  setActiveSafeMode(safeMode)
  const fatalHandler = createFatalHandler({
    logsDir: paths.logs,
    dataDir: paths.root,
    homeDir: homedir(),
    showErrorBox: (title, content) => dialog.showErrorBox(title, content),
    exit: (code) => app.exit(code),
    onFatal: () => safeMode.recordFatal(),
  })
  installGlobalErrorHandlers(fatalHandler)

  const startup = import('./startup.js')
  void startup.then(
    () => mark('startup_import_done'),
    () => undefined,
  )
  startup.catch((error: unknown) => {
    fatalHandler.handleFatal({ code: 'CAIRN_STARTUP_FAILED', stage: 'startup_import', error })
  })
  app.on('second-instance', () => {
    void startup.then((module) => module.focusPrimaryWindow()).catch(() => {})
  })
}
