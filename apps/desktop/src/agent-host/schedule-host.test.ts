import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry } from '@cairn/core'
import type { ToolContext } from '@cairn/core'
import {
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_REMOVE_TOOL,
  SCHEDULE_SET_ENABLED_TOOL,
  SCHEDULE_UPDATE_TOOL,
} from '@cairn/core'
import { registerScheduleToolsFromEndpoint } from './schedule-host.js'

const ctx = {} as ToolContext

const task = () => ({
  taskId: 'id-1',
  title: 'T',
  projectPath: '/ws',
  prompt: 'p',
  permissionMode: 'read-only' as const,
  spec: { kind: 'cron' as const, expression: '0 9 * * *' },
  enabled: true,
  runCount: 0,
  createdAt: 1,
  updatedAt: 1,
})

describe('registerScheduleToolsFromEndpoint', () => {
  it('wires host.schedule RPC methods', async () => {
    const registry = createToolRegistry()
    const request = vi.fn(async (method: string) => {
      switch (method) {
        case 'host.schedule.list':
          return { tasks: [] }
        case 'host.schedule.preview':
          return { runs: [1, 2, 3] }
        case 'host.schedule.create':
          return task()
        case 'host.schedule.update':
          return { ...task(), title: 'T2' }
        case 'host.schedule.remove':
          return {}
        case 'host.schedule.setEnabled':
          return { ...task(), enabled: false }
        default:
          throw new Error(`unexpected ${method}`)
      }
    })
    registerScheduleToolsFromEndpoint(
      registry,
      { mode: 'interactive', workspacePath: '/ws' },
      { request: request as never },
    )

    await registry.get(SCHEDULE_LIST_TOOL)!.execute({}, ctx)
    expect(request).toHaveBeenCalledWith('host.schedule.list', {})

    await registry.get(SCHEDULE_UPDATE_TOOL)!.execute(
      {
        taskId: 'id-1',
        title: 'T2',
        projectPath: '/ws',
        prompt: 'p2',
        spec: { kind: 'cron', expression: '0 10 * * *' },
        permissionMode: 'read-only',
        enabled: true,
      },
      ctx,
    )
    expect(request).toHaveBeenCalledWith(
      'host.schedule.update',
      expect.objectContaining({ taskId: 'id-1', title: 'T2' }),
    )

    await registry.get(SCHEDULE_CREATE_TOOL)!.execute(
      {
        title: 'T',
        prompt: 'p',
        spec: { kind: 'cron', expression: '0 9 * * 1-5' },
      },
      ctx,
    )
    expect(request).toHaveBeenCalledWith(
      'host.schedule.create',
      expect.objectContaining({
        projectPath: '/ws',
        spec: { kind: 'cron', expression: '0 9 * * 1-5' },
      }),
    )

    await registry.get(SCHEDULE_REMOVE_TOOL)!.execute({ taskId: 'id-1' }, ctx)
    expect(request).toHaveBeenCalledWith('host.schedule.remove', { taskId: 'id-1' })

    await registry.get(SCHEDULE_SET_ENABLED_TOOL)!.execute({ taskId: 'id-1', enabled: false }, ctx)
    expect(request).toHaveBeenCalledWith('host.schedule.setEnabled', {
      taskId: 'id-1',
      enabled: false,
    })

    const unattendedRegistry = createToolRegistry()
    registerScheduleToolsFromEndpoint(
      unattendedRegistry,
      { mode: 'unattended', workspacePath: '/ws' },
      { request: request as never },
    )
    await expect(unattendedRegistry.get(SCHEDULE_LIST_TOOL)!.execute({}, ctx)).rejects.toThrow(
      /unattended/i,
    )
  })
})
