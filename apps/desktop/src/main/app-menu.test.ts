import { describe, expect, it, vi } from 'vitest'
import { macApplicationMenu, shouldInstallApplicationMenu } from './app-menu.js'

describe('macApplicationMenu', () => {
  it('provides the standard application, edit, window and help menus', () => {
    const onExport = () => {}
    expect(macApplicationMenu(onExport, '导出诊断信息…')).toEqual([
      { role: 'appMenu' },
      { role: 'editMenu' },
      { role: 'windowMenu' },
      {
        role: 'help',
        submenu: [
          {
            label: '导出诊断信息…',
            click: expect.any(Function),
          },
        ],
      },
    ])
  })

  it('has default no-op callback and label', () => {
    const help = macApplicationMenu().at(3) as {
      submenu: { label: string; click: () => void }[]
    }
    expect(help.submenu[0]!.label).toBe('Export Diagnostics…')
    expect(() => help.submenu[0]!.click()).not.toThrow()
  })

  it('invokes the diagnostics callback from the help item', () => {
    const onExport = vi.fn()
    const help = macApplicationMenu(onExport, 'Export').at(3) as {
      submenu: { click: () => void }[]
    }
    help.submenu[0]!.click()
    expect(onExport).toHaveBeenCalledOnce()
  })
})

describe('shouldInstallApplicationMenu', () => {
  it('installs a menu bar on macOS only', () => {
    expect(shouldInstallApplicationMenu('darwin')).toBe(true)
    expect(shouldInstallApplicationMenu('win32')).toBe(false)
    expect(shouldInstallApplicationMenu('linux')).toBe(false)
  })
})
