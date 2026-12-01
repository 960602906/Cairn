import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, type ToolContext } from './tools.js'

const ctx = {} as ToolContext
import {
  registerScheduleTools,
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_LIST_TOOL,
  type ScheduleToolHost,
} from './schedule-tools.js'

const execute = async (
  registry: ReturnType<typeof createToolRegistry>,
  name: string,
  input: unknown,
) => {
  const tool = registry.get(name)
  if (!tool) throw new Error(`missing tool ${name}`)
  return tool.execute(input, ctx)
}

function host(overrides: Partial<ScheduleToolHost> = {}): ScheduleToolHost {
  return {
    mode: 'interactive',
    defaultProjectPath: '/work/proj',
    list: vi.fn(async () => ({ tasks: [] })),
    preview: vi.fn(async () => ({ runs: [] })),
    create: vi.fn(async () => ({
      taskId: 't1',
      title: 'Test',
      projectPath: '/work/proj',
      prompt: 'p',
      permissionMode: 'read-only' as const,
      spec: { kind: 'cron' as const, expression: '0 9 * * *' },
      enabled: true,
      runCount: 0,
      createdAt: 1,
      updatedAt: 1,
    })),
    update: vi.fn(),
    remove: vi.fn(async () => undefined),
    setEnabled: vi.fn(),
    ...overrides,
  }
}

describe('schedule-tools', () => {
  it('rejects unattended runs', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(registry, host({ mode: 'unattended' }))
    await expect(execute(registry, SCHEDULE_LIST_TOOL, {})).rejects.toThrow(/unattended/i)
  })

  it('requires confirmFullAccess for full-access create', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(registry, host())
    await expect(
      execute(registry, SCHEDULE_CREATE_TOOL, {
        title: 'Risky',
        prompt: 'do work',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'full-access',
      }),
    ).rejects.toThrow(/confirmFullAccess/)
  })

  it('creates with default project path', async () => {
    const registry = createToolRegistry()
    const create = vi.fn(async () => ({
      taskId: 't1',
      title: 'Daily',
      projectPath: '/work/proj',
      prompt: 'go',
      permissionMode: 'read-only' as const,
      spec: { kind: 'cron' as const, expression: '0 9 * * *' },
      enabled: true,
      runCount: 0,
      createdAt: 1,
      updatedAt: 1,
    }))
    registerScheduleTools(registry, host({ create }))
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'Daily',
      prompt: 'go',
      spec: { kind: 'cron', expression: '0 9 * * *' },
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: '/work/proj',
        permissionMode: 'read-only',
      }),
    )
  })
})
