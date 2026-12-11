/**
 * 窗口外观与自绘按钮（M11-06 从 `startup.ts` 拆出）：主题跟随与 Windows / Linux 的窗口控制。
 *
 * 只依赖 Electron 与纯函数 `window-chrome.ts`，不读取设置本身；调用方传入当前主题。
 */
import { BrowserWindow, ipcMain, nativeTheme } from 'electron'
import type { Theme } from '@cairn/protocol'
import { WINDOW_CONTROLS_CHANNEL } from '../shared/window-controls.js'
import {
  followsSystemTheme,
  isDarkChromeTheme,
  resolveChromeTheme,
  windowChromeOptions,
} from './window-chrome.js'

/** 把主题设置映射成 Electron 的 system / light / dark（标题栏与滚动条跟随明暗）。 */
export function nativeThemeSource(theme: Theme): 'system' | 'light' | 'dark' {
  if (followsSystemTheme(theme)) return 'system'
  return isDarkChromeTheme(resolveChromeTheme(theme, true)) ? 'dark' : 'light'
}

/** 窗口底色跟随实际主题；页面加载前也不闪旧颜色。 */
export function applyWindowChrome(getTheme: () => Theme | undefined): void {
  const theme = resolveChromeTheme(getTheme(), nativeTheme.shouldUseDarkColors)
  for (const window of BrowserWindow.getAllWindows()) {
    window.setBackgroundColor(windowChromeOptions(process.platform, theme).backgroundColor)
  }
}

/** 系统主题跟随设置：切换后同时更新界面与系统按钮颜色。 */
export function followThemeSetting(getTheme: () => Theme | undefined): void {
  nativeTheme.themeSource = nativeThemeSource(getTheme() ?? 'system')
  nativeTheme.on('updated', () => applyWindowChrome(getTheme))
}

/** Windows / Linux 自绘按钮的主进程动作：只接受无参数的最小化、最大化与关闭。 */
export function registerWindowControls(): void {
  const fromEvent = (event: Electron.IpcMainInvokeEvent): BrowserWindow | undefined =>
    BrowserWindow.fromWebContents(event.sender) ?? undefined
  ipcMain.handle(WINDOW_CONTROLS_CHANNEL.minimize, (event) => {
    fromEvent(event)?.minimize()
  })
  ipcMain.handle(WINDOW_CONTROLS_CHANNEL.toggleMaximize, (event) => {
    const window = fromEvent(event)
    if (!window) return false
    if (window.isMaximized()) window.unmaximize()
    else window.maximize()
    return window.isMaximized()
  })
  ipcMain.handle(WINDOW_CONTROLS_CHANNEL.close, (event) => {
    fromEvent(event)?.close()
  })
  ipcMain.handle(
    WINDOW_CONTROLS_CHANNEL.isMaximized,
    (event) => fromEvent(event)?.isMaximized() ?? false,
  )
}
