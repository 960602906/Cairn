import { describe, expect, it, vi } from 'vitest'
import { RpcError, ScheduleErrorCode } from '@cairn/protocol'
import { createToolRegistry, ToolError, ToolErrorCode, type ToolContext } from './tools.js'
import {
  registerScheduleTools,
  isScheduleToolName,
  SCHEDULE_CREATE_TOOL,
  SCHEDULE_LIST_TOOL,
  SCHEDULE_REMOVE_TOOL,
  SCHEDULE_SET_ENABLED_TOOL,
  SCHEDULE_UPDATE_TOOL,
  type ScheduleToolHost,
} from './schedule-tools.js'

const ctx = {} as ToolContext

const execute = async (
  registry: ReturnType<typeof createToolRegistry>,
  name: string,
  input: unknown,
) => {
  const tool = registry.get(name)
  if (!tool) throw new Error(`missing tool ${name}`)
  return tool.execute(input, ctx)
}

const sampleTask = {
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
}

function host(overrides: Partial<ScheduleToolHost> = {}): ScheduleToolHost {
  return {
    mode: 'interactive',
    defaultProjectPath: '/work/proj',
    list: vi.fn(async () => ({ tasks: [] })),
    preview: vi.fn(async () => ({ runs: [] })),
    create: vi.fn(async () => sampleTask),
    update: vi.fn(async () => sampleTask),
    remove: vi.fn(async () => undefined),
    setEnabled: vi.fn(async () => ({ ...sampleTask, enabled: false })),
    ...overrides,
  }
}

describe('schedule-tools', () => {
  it('recognizes schedule tool names', () => {
    expect(isScheduleToolName(SCHEDULE_CREATE_TOOL)).toBe(true)
    expect(isScheduleToolName('write_file')).toBe(false)
  })
  it('rejects unattended runs', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(registry, host({ mode: 'unattended' }))
    for (const name of [
      SCHEDULE_LIST_TOOL,
      SCHEDULE_CREATE_TOOL,
      SCHEDULE_UPDATE_TOOL,
      SCHEDULE_REMOVE_TOOL,
      SCHEDULE_SET_ENABLED_TOOL,
    ]) {
      await expect(execute(registry, name, { taskId: 't1', enabled: true })).rejects.toThrow(
        /unattended/i,
      )
    }
  })

  it('lists tasks and formats output', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        list: vi.fn(async () => ({
          tasks: [sampleTask, { ...sampleTask, taskId: 't2', title: 'B' }],
        })),
      }),
    )
    const emptyRegistry = createToolRegistry()
    registerScheduleTools(emptyRegistry, host())
    const empty = await execute(emptyRegistry, SCHEDULE_LIST_TOOL, {})
    const emptyText = empty.content[0]
    expect(emptyText?.type).toBe('text')
    if (emptyText?.type === 'text') expect(emptyText.text).toBe('No scheduled tasks.')

    const out = await execute(registry, SCHEDULE_LIST_TOOL, {})
    const listed = out.content[0]
    expect(listed?.type).toBe('text')
    if (listed?.type === 'text') expect(listed.text).toContain('t1')
    const disabledRegistry = createToolRegistry()
    registerScheduleTools(
      disabledRegistry,
      host({
        list: vi.fn(async () => ({ tasks: [{ ...sampleTask, enabled: false }] })),
      }),
    )
    const disabledOut = await execute(disabledRegistry, SCHEDULE_LIST_TOOL, {})
    const disabledText = disabledOut.content[0]
    if (disabledText?.type === 'text') expect(disabledText.text).toContain('enabled=false')
  })

  it('requires confirmFullAccess for full-access update', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(registry, host())
    await expect(
      execute(registry, SCHEDULE_UPDATE_TOOL, {
        taskId: 't1',
        title: 'Risky',
        projectPath: '/work/proj',
        prompt: 'do work',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'full-access',
        enabled: true,
      }),
    ).rejects.toThrow(/confirmFullAccess/)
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

  it('summarizes once tasks in list output', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        list: vi.fn(async () => ({
          tasks: [{ ...sampleTask, spec: { kind: 'once' as const, at: 1_735_689_600_000 } }],
        })),
      }),
    )
    const out = await execute(registry, SCHEDULE_LIST_TOOL, {})
    const listed = out.content[0]
    if (listed?.type === 'text') expect(listed.text).toContain('once at')
  })

  it('creates with default project path and weekdays cron', async () => {
    const registry = createToolRegistry()
    const create = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ create }))
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'Daily',
      prompt: 'go',
      spec: { kind: 'cron', expression: '0 9 * * 1-5' },
    })
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'Other',
      prompt: 'go',
      projectPath: '/custom',
      spec: { kind: 'cron', expression: '0 9 * * 1-5' },
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        projectPath: '/work/proj',
        permissionMode: 'read-only',
        spec: { kind: 'cron', expression: '0 9 * * 1-5' },
      }),
    )
    expect(create).toHaveBeenLastCalledWith(expect.objectContaining({ projectPath: '/custom' }))
  })

  it('rejects invalid spec shapes', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(registry, host())
    await expect(
      execute(registry, SCHEDULE_CREATE_TOOL, {
        title: 'X',
        prompt: 'p',
        spec: { cron: '0 9 * * 1-5' },
      }),
    ).rejects.toThrow(/kind/i)
  })

  it('updates, removes, and toggles enabled', async () => {
    const registry = createToolRegistry()
    const update = vi.fn(async () => sampleTask)
    const remove = vi.fn()
    const setEnabled = vi.fn(async () => ({ ...sampleTask, enabled: true }))
    registerScheduleTools(registry, host({ update, remove, setEnabled }))

    await execute(registry, SCHEDULE_UPDATE_TOOL, {
      taskId: 't1',
      title: 'T',
      projectPath: '/work/proj',
      prompt: 'p',
      spec: { kind: 'once', at: 1_735_689_600_000 },
      permissionMode: 'auto',
      enabled: true,
    })
    expect(update).toHaveBeenCalled()

    await execute(registry, SCHEDULE_REMOVE_TOOL, { taskId: 't1' })
    expect(remove).toHaveBeenCalledWith('t1')

    await execute(registry, SCHEDULE_SET_ENABLED_TOOL, { taskId: 't1', enabled: true })
    expect(setEnabled).toHaveBeenCalledWith('t1', true)
  })

  it('maps RpcError on update and remove', async () => {
    const updateRegistry = createToolRegistry()
    registerScheduleTools(
      updateRegistry,
      host({
        update: vi.fn(async () => {
          throw new RpcError('schedule.invalid_spec')
        }),
      }),
    )
    await expect(
      execute(updateRegistry, SCHEDULE_UPDATE_TOOL, {
        taskId: 't1',
        title: 'T',
        projectPath: '/work/proj',
        prompt: 'p',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'read-only',
        enabled: true,
      }),
    ).rejects.toThrow(/schedule\.invalid_spec/)
  })

  it('maps unknown RpcError codes from host', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        setEnabled: vi.fn(async () => {
          throw new RpcError('schedule.not_found')
        }),
      }),
    )
    await expect(
      execute(registry, SCHEDULE_SET_ENABLED_TOOL, { taskId: 't1', enabled: true }),
    ).rejects.toThrow(/schedule\.not_found/)
  })

  it('maps RpcError codes from host', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        create: vi.fn(async () => {
          throw new RpcError(ScheduleErrorCode.ChatForbidden)
        }),
      }),
    )
    await expect(
      execute(registry, SCHEDULE_CREATE_TOOL, {
        title: 'T',
        prompt: 'p',
        spec: { kind: 'cron', expression: '0 9 * * *' },
      }),
    ).rejects.toThrow(/cannot change scheduled tasks/i)
  })

  it('passes only model when agent omitted', async () => {
    const registry = createToolRegistry()
    const create = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ create }))
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'T',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      model: { providerId: 'p', modelId: 'm' },
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        model: { providerId: 'p', modelId: 'm' },
      }),
    )
    expect(create).toHaveBeenCalledWith(expect.not.objectContaining({ agent: expect.anything() }))
  })

  it('passes agent and model when provided', async () => {
    const registry = createToolRegistry()
    const create = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ create }))
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'T',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      agent: { id: 'a', version: 1 },
      model: { providerId: 'p', modelId: 'm' },
    })
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: { id: 'a', version: 1 },
        model: { providerId: 'p', modelId: 'm' },
      }),
    )
  })

  it('maps full-access confirm and generic execution errors', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        create: vi.fn(async () => {
          throw new RpcError(ScheduleErrorCode.FullAccessConfirmRequired)
        }),
      }),
    )
    await expect(
      execute(registry, SCHEDULE_CREATE_TOOL, {
        title: 'T',
        prompt: 'p',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'full-access',
        confirmFullAccess: true,
      }),
    ).rejects.toThrow(/confirmFullAccess/)

    const removeRegistry = createToolRegistry()
    registerScheduleTools(
      removeRegistry,
      host({
        remove: vi.fn(async () => {
          throw new RpcError('schedule.not_found')
        }),
      }),
    )
    await expect(execute(removeRegistry, SCHEDULE_REMOVE_TOOL, { taskId: 'x' })).rejects.toThrow(
      /schedule\.not_found/,
    )

    const listRegistry = createToolRegistry()
    registerScheduleTools(
      listRegistry,
      host({
        list: vi.fn(async () => {
          throw new Error('boom')
        }),
      }),
    )
    await expect(execute(listRegistry, SCHEDULE_LIST_TOOL, {})).rejects.toThrow(/boom/)
  })

  it('rejects invalid zod bodies', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(registry, host())
    await expect(execute(registry, SCHEDULE_CREATE_TOOL, { prompt: 'p' })).rejects.toThrow()
    await expect(execute(registry, SCHEDULE_REMOVE_TOOL, {})).rejects.toThrow()
    await expect(execute(registry, SCHEDULE_SET_ENABLED_TOOL, { taskId: 't' })).rejects.toThrow()
    await expect(execute(registry, SCHEDULE_UPDATE_TOOL, { taskId: 't1' })).rejects.toThrow()
  })

  it('re-throws ToolError from host unchanged', async () => {
    const registry = createToolRegistry()
    const err = new ToolError(ToolErrorCode.InvalidInput, 'nope', { name: SCHEDULE_UPDATE_TOOL })
    registerScheduleTools(
      registry,
      host({
        update: vi.fn(async () => {
          throw err
        }),
      }),
    )
    await expect(
      execute(registry, SCHEDULE_UPDATE_TOOL, {
        taskId: 't1',
        title: 'T',
        projectPath: '/work/proj',
        prompt: 'p',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        permissionMode: 'read-only',
        enabled: true,
      }),
    ).rejects.toBe(err)
  })

  it('reports disabled tasks in set_enabled output', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        setEnabled: vi.fn(async () => ({ ...sampleTask, enabled: false })),
      }),
    )
    const out = await execute(registry, SCHEDULE_SET_ENABLED_TOOL, { taskId: 't1', enabled: false })
    const text = out.content[0]
    expect(text?.type).toBe('text')
    if (text?.type === 'text') expect(text.text).toMatch(/Disabled/)
  })

  it('creates with enabled false and surfaces non-Error throws', async () => {
    const registry = createToolRegistry()
    registerScheduleTools(
      registry,
      host({
        create: vi.fn(async () => {
          throw 'bad'
        }),
      }),
    )
    await expect(
      execute(registry, SCHEDULE_CREATE_TOOL, {
        title: 'T',
        prompt: 'p',
        spec: { kind: 'cron', expression: '0 9 * * *' },
        enabled: false,
      }),
    ).rejects.toThrow(/bad/)
    const disabledRegistry = createToolRegistry()
    const create = vi.fn(async () => sampleTask)
    registerScheduleTools(disabledRegistry, host({ create }))
    await execute(disabledRegistry, SCHEDULE_CREATE_TOOL, {
      title: 'T',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      enabled: false,
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ enabled: false }))
  })

  it('accepts full-access create with confirm flag', async () => {
    const registry = createToolRegistry()
    const create = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ create }))
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'T',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      permissionMode: 'full-access',
      confirmFullAccess: true,
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ confirmFullAccess: true }))
  })

  it('creates with auto permission mode', async () => {
    const registry = createToolRegistry()
    const create = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ create }))
    await execute(registry, SCHEDULE_CREATE_TOOL, {
      title: 'T',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      permissionMode: 'auto',
    })
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ permissionMode: 'auto' }))
  })

  it('passes agent and model on schedule_update', async () => {
    const registry = createToolRegistry()
    const update = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ update }))
    await execute(registry, SCHEDULE_UPDATE_TOOL, {
      taskId: 't1',
      title: 'T',
      projectPath: '/work/proj',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      permissionMode: 'read-only',
      enabled: true,
      agent: { id: 'agent.a', version: 2 },
      model: { providerId: 'prov', modelId: 'mod' },
    })
    expect(update).toHaveBeenCalledWith(
      expect.objectContaining({
        agent: { id: 'agent.a', version: 2 },
        model: { providerId: 'prov', modelId: 'mod' },
      }),
    )
  })

  it('passes confirmFullAccess through update', async () => {
    const registry = createToolRegistry()
    const update = vi.fn(async () => sampleTask)
    registerScheduleTools(registry, host({ update }))
    await execute(registry, SCHEDULE_UPDATE_TOOL, {
      taskId: 't1',
      title: 'T',
      projectPath: '/work/proj',
      prompt: 'p',
      spec: { kind: 'cron', expression: '0 9 * * *' },
      permissionMode: 'full-access',
      enabled: true,
      confirmFullAccess: true,
    })
    expect(update).toHaveBeenCalledWith(expect.objectContaining({ confirmFullAccess: true }))
  })
})
