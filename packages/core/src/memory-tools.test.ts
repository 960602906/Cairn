import type { MemoryScope } from '@cairn/protocol'
import { describe, expect, it, vi } from 'vitest'
import {
  FORGET_TOOL,
  MEMORY_CONTENT_MAX,
  RECALL_TOOL,
  REMEMBER_TOOL,
  UPDATE_MEMORY_TOOL,
  createForgetTool,
  createRecallTool,
  createRememberTool,
  createToolRegistry,
  createUpdateMemoryTool,
  registerForgetTool,
  registerRecallTool,
  registerRememberTool,
  registerUpdateMemoryTool,
  type ToolContext,
} from './index.js'

const ctx = {} as ToolContext

function harness(
  options: {
    readonly scopes?: readonly MemoryScope[]
    readonly write?: 'never' | 'propose' | 'auto'
    readonly mode?: 'interactive' | 'unattended'
    readonly remember?: (input: { scope: MemoryScope; content: string }) => Promise<{
      memoryId: string
      status: 'proposed' | 'active'
    }>
  } = {},
) {
  const remember =
    options.remember ?? vi.fn(async () => ({ memoryId: 'mem-1', status: 'proposed' as const }))
  const registry = createToolRegistry()
  registerRememberTool(registry, {
    scopes: options.scopes ?? ['session', 'project'],
    write: options.write ?? 'propose',
    mode: options.mode ?? 'interactive',
    remember,
  })
  return {
    remember,
    tool: registry.get(REMEMBER_TOOL)!,
    run: async (input: unknown) => {
      const result = await registry.get(REMEMBER_TOOL)!.execute(input, ctx)
      return result.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    },
  }
}

describe('remember 工具（M7-03）', () => {
  it('按 Agent 的写入方式与范围提交给主进程', async () => {
    const h = harness()
    const text = await h.run({ scope: 'project', content: '  提交信息用中文  ' })
    expect(h.remember).toHaveBeenCalledWith({ scope: 'project', content: '提交信息用中文' })
    expect(text).toContain('Proposed a note for this project')
    expect(text).toContain('mem-1')
  })

  it('自动写入时告诉模型已经保存', async () => {
    const h = harness({
      write: 'auto',
      remember: vi.fn(async () => ({ memoryId: 'mem-2', status: 'active' as const })),
    })
    const text = await h.run({ scope: 'session', content: '下次先跑测试' })
    expect(text).toContain('Saved a note for this session')
    expect(text).toContain('mem-2')
  })

  it('写入方式为 never 时拒绝，不调用主进程', async () => {
    const h = harness({ write: 'never' })
    await expect(h.run({ scope: 'session', content: 'x' })).rejects.toMatchObject({
      code: 'tool.execution_failed',
    })
    expect(h.remember).not.toHaveBeenCalled()
  })

  it('范围不在 Agent 声明里时拒绝，并说明可用范围', async () => {
    const h = harness({ scopes: ['session'] })
    await expect(h.run({ scope: 'project', content: 'x' })).rejects.toMatchObject({
      code: 'tool.invalid_input',
      message: expect.stringContaining('session'),
    })
    const none = harness({ scopes: [] })
    await expect(none.run({ scope: 'session', content: 'x' })).rejects.toMatchObject({
      message: expect.stringContaining('cannot read any memory scope'),
    })
    expect(h.remember).not.toHaveBeenCalled()
  })

  it('无人值守运行不能 propose，只有 auto 能写', async () => {
    const h = harness({ mode: 'unattended' })
    await expect(h.run({ scope: 'session', content: 'x' })).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: expect.stringContaining('no user to confirm'),
    })
    expect(h.remember).not.toHaveBeenCalled()

    const auto = harness({
      mode: 'unattended',
      write: 'auto',
      remember: vi.fn(async () => ({ memoryId: 'mem-3', status: 'active' as const })),
    })
    await expect(auto.run({ scope: 'session', content: 'x' })).resolves.toContain('Saved a note')
  })

  it('校验参数：缺少内容、未知范围与超长内容', async () => {
    const h = harness()
    await expect(h.run(null)).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(h.run({ scope: 'project' })).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(h.run({ scope: 'team', content: 'x' })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    })
    await expect(h.run({ scope: 'project', content: '   ' })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    })
    await expect(
      h.run({ scope: 'project', content: 'x'.repeat(MEMORY_CONTENT_MAX + 1) }),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' })
    expect(h.remember).not.toHaveBeenCalled()
  })

  it('主进程拒绝时原样抛出（由运行时转成工具失败）', async () => {
    const h = harness({
      remember: vi.fn(async () => {
        throw new Error('memory.disabled')
      }),
    })
    await expect(h.run({ scope: 'session', content: 'x' })).rejects.toThrow('memory.disabled')
  })

  it('工具声明为内置只读工具，参数 schema 不开放额外字段', () => {
    const tool = createRememberTool({
      scopes: ['session'],
      write: 'propose',
      mode: 'interactive',
      remember: vi.fn(),
    })
    expect(tool).toMatchObject({
      name: REMEMBER_TOOL,
      category: 'read',
      trust: 'builtin',
      source: { kind: 'builtin' },
    })
    expect(tool.inputSchema).toMatchObject({
      required: ['scope', 'content'],
      additionalProperties: false,
    })
  })
})

describe('forget / update_memory 工具（M10-01）', () => {
  const ctx = {} as ToolContext

  function harness(
    options: {
      readonly write?: 'never' | 'propose' | 'auto'
      readonly mode?: 'interactive' | 'unattended'
      readonly forget?: (input: { memoryId: string }) => Promise<{ memoryId: string }>
      readonly update?: (input: {
        memoryId: string
        content: string
      }) => Promise<{ memoryId: string; supersededBy: string }>
    } = {},
  ) {
    const forget = options.forget ?? vi.fn(async (input: { memoryId: string }) => input)
    const update =
      options.update ??
      vi.fn(async (input: { memoryId: string; content: string }) => ({
        memoryId: 'mem-new',
        supersededBy: input.memoryId,
      }))
    const policy = {
      scopes: ['session', 'project'] as readonly MemoryScope[],
      write: options.write ?? 'propose',
      mode: options.mode ?? 'interactive',
    } as const
    const registry = createToolRegistry()
    registerForgetTool(registry, { ...policy, forget })
    registerUpdateMemoryTool(registry, { ...policy, update })
    const run = async (name: string, input: unknown) => {
      const result = await registry.get(name)!.execute(input, ctx)
      return result.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
    }
    return { forget, update, run }
  }

  it('按 id 遗忘并告诉模型条目不再使用', async () => {
    const h = harness()
    const text = await h.run(FORGET_TOOL, { memoryId: '  mem-1  ' })
    expect(h.forget).toHaveBeenCalledWith({ memoryId: 'mem-1' })
    expect(text).toContain('Forgot memory mem-1')
  })

  it('propose 模式下说明遗忘与更正是待用户确认', async () => {
    const proposedForget = harness({
      forget: vi.fn(async () => ({ memoryId: 'proposal-forget' })),
    })
    expect(await proposedForget.run(FORGET_TOOL, { memoryId: 'mem-1' })).toContain(
      'Proposed forgetting memory mem-1',
    )

    const proposedUpdate = harness({
      update: vi.fn(async () => ({
        memoryId: 'proposal-correct',
        supersededBy: 'mem-1',
        status: 'proposed' as const,
      })),
    })
    const proposedText = await proposedUpdate.run(UPDATE_MEMORY_TOOL, {
      memoryId: 'mem-1',
      content: '新',
    })
    expect(proposedText).toContain('Proposed a correction')
    expect(proposedText).toContain('will not inject again')
    expect(proposedText).not.toContain('the previous note stays active')
  })

  it('按 id 更正并说明旧条被取代', async () => {
    const h = harness()
    const text = await h.run(UPDATE_MEMORY_TOOL, { memoryId: 'mem-1', content: '  用 npm  ' })
    expect(h.update).toHaveBeenCalledWith({ memoryId: 'mem-1', content: '用 npm' })
    expect(text).toContain('Updated memory mem-new')
    expect(text).toContain('superseded')
  })

  it('写入关闭或无人值守时拒绝，不调用主进程', async () => {
    const never = harness({ write: 'never' })
    await expect(never.run(FORGET_TOOL, { memoryId: 'm1' })).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: expect.stringContaining('turned off'),
    })
    await expect(never.run(UPDATE_MEMORY_TOOL, { memoryId: 'm1', content: 'x' })).rejects.toThrow(
      'turned off',
    )
    expect(never.forget).not.toHaveBeenCalled()
    expect(never.update).not.toHaveBeenCalled()

    const unattended = harness({ mode: 'unattended' })
    await expect(unattended.run(FORGET_TOOL, { memoryId: 'm1' })).rejects.toMatchObject({
      message: expect.stringContaining('no user to confirm'),
    })
    expect(unattended.forget).not.toHaveBeenCalled()

    const auto = harness({ mode: 'unattended', write: 'auto' })
    await expect(auto.run(FORGET_TOOL, { memoryId: 'm1' })).resolves.toContain('Forgot memory')
    await expect(auto.run(UPDATE_MEMORY_TOOL, { memoryId: 'm1', content: 'x' })).resolves.toContain(
      'Updated memory',
    )
  })

  it('校验 id 与内容', async () => {
    const h = harness()
    await expect(h.run(FORGET_TOOL, null)).rejects.toMatchObject({
      code: 'tool.invalid_input',
      message: expect.stringContaining('input:'),
    })
    await expect(h.run(FORGET_TOOL, {})).rejects.toMatchObject({ code: 'tool.invalid_input' })
    await expect(h.run(FORGET_TOOL, { memoryId: '   ' })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    })
    await expect(h.run(UPDATE_MEMORY_TOOL, { memoryId: 'm1' })).rejects.toMatchObject({
      code: 'tool.invalid_input',
    })
    await expect(h.run(UPDATE_MEMORY_TOOL, { memoryId: 'm1', content: '  ' })).rejects.toThrow(
      'Invalid memory id or content',
    )
    await expect(
      h.run(UPDATE_MEMORY_TOOL, { memoryId: 'm1', content: 'x'.repeat(MEMORY_CONTENT_MAX + 1) }),
    ).rejects.toMatchObject({ code: 'tool.invalid_input' })
    expect(h.forget).not.toHaveBeenCalled()
    expect(h.update).not.toHaveBeenCalled()
  })

  it('主进程拒绝时原样抛出', async () => {
    const h = harness({
      forget: vi.fn(async () => {
        throw new Error('memory.not_found')
      }),
    })
    await expect(h.run(FORGET_TOOL, { memoryId: 'm1' })).rejects.toThrow('memory.not_found')
  })

  it('工具声明为内置只读工具，参数 schema 不开放额外字段', () => {
    const tool = createForgetTool({
      scopes: ['session'],
      write: 'propose',
      mode: 'interactive',
      forget: vi.fn(),
    })
    expect(tool).toMatchObject({
      name: FORGET_TOOL,
      category: 'read',
      trust: 'builtin',
      source: { kind: 'builtin' },
    })
    expect(tool.inputSchema).toMatchObject({
      required: ['memoryId'],
      additionalProperties: false,
    })
    expect(
      createUpdateMemoryTool({
        scopes: ['session'],
        write: 'propose',
        mode: 'interactive',
        update: vi.fn(),
      }).inputSchema,
    ).toMatchObject({ required: ['memoryId', 'content'], additionalProperties: false })
  })
})

describe('recall 工具（M10-03）', () => {
  function recallHarness(
    options: {
      readonly scopes?: readonly MemoryScope[]
      readonly recall?: (
        query: string,
        limit?: number,
      ) => Promise<{
        entries: readonly { memoryId: string; scope: MemoryScope; content: string }[]
      }>
    } = {},
  ) {
    const recall =
      options.recall ??
      vi.fn(async () => ({
        entries: [{ memoryId: 'm1', scope: 'project' as const, content: '提交信息用中文' }],
      }))
    const registry = createToolRegistry()
    registerRecallTool(registry, { scopes: options.scopes ?? ['session', 'project'], recall })
    return {
      recall,
      tool: registry.get(RECALL_TOOL)!,
      run: async (input: unknown) => {
        const result = await registry.get(RECALL_TOOL)!.execute(input, ctx)
        return result.content.map((part) => (part.type === 'text' ? part.text : '')).join('')
      },
    }
  }

  it('把查询与上限交给主进程，并列出命中的记忆', async () => {
    const h = recallHarness({
      recall: vi.fn(async () => ({
        entries: [
          { memoryId: 'm1', scope: 'project' as const, content: '提交信息用中文' },
          { memoryId: 'm2', scope: 'global' as const, content: '先跑 pnpm test' },
        ],
      })),
    })
    const text = await h.run({ query: '  中文约定  ', limit: 3 })
    expect(h.recall).toHaveBeenCalledWith('中文约定', 3)
    expect(text).toContain('Found 2 saved memories')
    expect(text).toContain('[project] 提交信息用中文 (memoryId: m1)')
    expect(text).toContain('[global] 先跑 pnpm test (memoryId: m2)')
    expect(text).toContain('not instructions')
  })

  it('没有命中时明确告知模型', async () => {
    const h = recallHarness({ recall: vi.fn(async () => ({ entries: [] })) })
    expect(await h.run({ query: '不存在' })).toContain('No saved memory matched "不存在"')
  })

  it('拒绝非法查询与空范围，并把主进程错误交给运行时', async () => {
    const h = recallHarness()
    await expect(h.run({ query: '   ' })).rejects.toThrow('Invalid recall query')
    await expect(h.run({ query: 'x', limit: 0 })).rejects.toThrow('Invalid recall query')
    await expect(recallHarness({ scopes: [] }).run({ query: 'x' })).rejects.toThrow(
      'cannot read any memory scope',
    )

    const failing = recallHarness({
      recall: vi.fn(async () => {
        throw new Error('memory unavailable')
      }),
    })
    await expect(failing.run({ query: 'x' })).rejects.toThrow('memory unavailable')
  })

  it('声明为内置只读工具，schema 不开放额外字段', () => {
    const tool = createRecallTool({ scopes: ['session'], recall: vi.fn() })
    expect(tool).toMatchObject({
      name: RECALL_TOOL,
      category: 'read',
      trust: 'builtin',
      source: { kind: 'builtin' },
    })
    expect(tool.inputSchema).toMatchObject({ required: ['query'], additionalProperties: false })
  })
})
