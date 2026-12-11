/**
 * 应用菜单（M6-02、M11-08）。
 *
 * 只有 macOS 需要常驻菜单栏：应用、编辑、窗口三项覆盖“关于 / 隐藏 / 退出”“撤销与剪贴板”
 * （⌘Z、⌘C、⌘V、⌘A）与“最小化 / 缩放”；「帮助」提供诊断包导出。标签与快捷键由 Electron
 * 的 `role` 按系统语言提供，只有导出项由调用方传入已翻译的文案。
 * Windows / Linux 的标题栏由界面自绘，保持 Electron 的默认行为。
 */
import type { MenuItemConstructorOptions } from 'electron'

/** macOS 菜单栏；顺序与应用、编辑、窗口、帮助的常规布局一致。 */
export function macApplicationMenu(
  onExportDiagnostics: () => void = () => {},
  exportDiagnosticsLabel = 'Export Diagnostics…',
): MenuItemConstructorOptions[] {
  return [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'windowMenu' },
    {
      role: 'help',
      submenu: [{ label: exportDiagnosticsLabel, click: () => onExportDiagnostics() }],
    },
  ]
}

/** 是否需要在启动时设置应用菜单。 */
export const shouldInstallApplicationMenu = (platform: string = process.platform): boolean =>
  platform === 'darwin'
