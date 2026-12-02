import { describe, expect, it, vi } from 'vitest'
import { createSettingsSlice } from './settings-slice.js'
import type { SliceContext } from './types.js'

function setup() {
  const request = vi.fn()
  const set = vi.fn()
  const get = vi.fn(() => ({}))
  const run = vi.fn(async (action: () => Promise<unknown>) => {
    try {
      return await action()
    } catch {
      return undefined
    }
  })
  const slice = createSettingsSlice({
    api: { request } as unknown as SliceContext['api'],
    set: set as unknown as SliceContext['set'],
    get: get as unknown as SliceContext['get'],
    run: run as unknown as SliceContext['run'],
    setAwaiting: vi.fn(),
  })
  return { slice, request }
}

describe('createSettingsSlice · 外部终端（ADR-0058）', () => {
  it('terminalOptions 返回探测结果，失败时为 undefined', async () => {
    const { slice, request } = setup()
    const info = {
      detected: 'Terminal',
      options: [{ id: 'auto' as const, label: 'auto', available: true }],
    }
    request.mockResolvedValueOnce(info)
    await expect(slice.terminalOptions()).resolves.toEqual(info)
    expect(request).toHaveBeenCalledWith('settings.terminal', {})

    request.mockRejectedValueOnce(new Error('offline'))
    await expect(slice.terminalOptions()).resolves.toBeUndefined()
  })

  it('openTerminal 带上可选路径并返回是否成功', async () => {
    const { slice, request } = setup()
    request.mockResolvedValueOnce({})
    await expect(slice.openTerminal('p1')).resolves.toBe(true)
    expect(request).toHaveBeenCalledWith('fs.openTerminal', { projectId: 'p1' })

    request.mockResolvedValueOnce({})
    await expect(slice.openTerminal('p1', 'src/app.ts')).resolves.toBe(true)
    expect(request).toHaveBeenCalledWith('fs.openTerminal', {
      projectId: 'p1',
      path: 'src/app.ts',
    })

    request.mockRejectedValueOnce(new Error('no terminal'))
    await expect(slice.openTerminal('p1')).resolves.toBe(false)
  })
})
