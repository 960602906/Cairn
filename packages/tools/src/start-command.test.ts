import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createToolRegistry, ToolError } from '@cairn/core'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { registerBackgroundCommandTool } from './index.js'
import { createStartCommandTool } from './start-command.js'
import { createPathResolver } from './paths.js'
import { createFixture, runTool, toolContext, type Fixture } from './testing/fixture.js'

let fx: Fixture
beforeEach(async () => {
  fx = await createFixture()
})
afterEach(() => fx.dispose())

const command = {
  commandId: 'cmd1',
  sessionId: 's1',
  runId: 'r1',
  command: 'server',
  cwd: '/work',
  startedAt: 1,
  status: 'running' as const,
}

describe('start_command', () => {
  it('registers the tool through the execute helper', () => {
    const registry = createToolRegistry()
    registerBackgroundCommandTool(registry, { start: async () => command })
    expect(registry.get('start_command')?.category).toBe('execute')
  })

  it('starts in the workspace root and returns the command id', async () => {
    const start = vi.fn(async () => command)
    const result = await runTool(
      createStartCommandTool({ start }),
      { command: 'server' },
      toolContext(fx.root),
    )
    expect(start).toHaveBeenCalledWith({ command: 'server', cwd: fx.root })
    expect(result).toBe(
      `Started background command cmd1 in ${fx.root}. It keeps running after this tool returns.`,
    )
  })

  it('resolves an explicit workspace-relative directory for approval and execution', async () => {
    const start = vi.fn(async () => command)
    const tool = createStartCommandTool({ start })
    const ctx = toolContext(fx.root)
    await expect(tool.describeForApproval!({ command: 'server', cwd: '.' }, ctx)).resolves.toEqual({
      summary: `Start a background command in ${fx.root}; it keeps running until stopped or the app exits`,
      command: 'server',
    })
    await runTool(tool, { command: 'server', cwd: '.', timeoutSeconds: 30 }, ctx)
    expect(start).toHaveBeenCalledWith({ command: 'server', cwd: fx.root, timeoutSeconds: 30 })
  })

  it('describes the default workspace for approval', async () => {
    const tool = createStartCommandTool({ start: async () => command })
    await expect(
      tool.describeForApproval!({ command: 'server' }, toolContext(fx.root)),
    ).resolves.toEqual({
      summary: `Start a background command in ${fx.root}; it keeps running until stopped or the app exits`,
      command: 'server',
    })
  })

  it('passes the sandbox policy and declares the execution (M5-04)', async () => {
    const start = vi.fn(async () => command)
    const sandbox = { profile: 'read-only' as const, network: 'none' as const }
    const execution = {
      profile: 'read-only' as const,
      network: 'none' as const,
      mechanism: 'restricted-token' as const,
      enforced: true,
      networkIsolated: false,
    }
    const tool = createStartCommandTool({ start, sandbox, execution })
    expect(tool.sandbox).toEqual(execution)
    await runTool(tool, { command: 'server' }, toolContext(fx.root))
    expect(start).toHaveBeenCalledWith({ command: 'server', cwd: fx.root, sandbox })
  })

  it('rejects paths outside the workspace and reports start failures', async () => {
    const tool = createStartCommandTool({
      start: async () => {
        throw new Error('full')
      },
    })
    const ctx = toolContext(fx.root)
    await expect(
      tool.normalize!({ command: 'server', cwd: '../outside' }, ctx),
    ).rejects.toBeInstanceOf(ToolError)
    await expect(runTool(tool, { command: 'server' }, ctx)).rejects.toMatchObject({
      code: 'command.start_failed',
      message: 'Cannot start the background command: full',
    })
  })

  it('rejects skill directories as cwd (P2-5)', async () => {
    const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-start-cwd-')))
    const work = path.join(base, 'work')
    const skill = path.join(work, '.cairn', 'skills', 'demo')
    await fs.mkdir(skill, { recursive: true })
    try {
      const ctx = {
        ...toolContext(work),
        resolvePath: createPathResolver(work, { readOnlyRoots: () => [skill] }),
      }
      const tool = createStartCommandTool({ start: async () => command })
      // normalize 阶段就拒绝：后台进程的工作目录不能是只读技能目录
      await expect(
        tool.normalize!({ command: 'server', cwd: '.cairn/skills/demo' }, ctx),
      ).rejects.toMatchObject({ code: 'path.read_only' })
      await expect(
        tool.describeForApproval!({ command: 'server', cwd: '.cairn/skills/demo' }, ctx),
      ).rejects.toMatchObject({ code: 'path.read_only' })
      await expect(
        runTool(tool, { command: 'server', cwd: '.cairn/skills/demo' }, ctx),
      ).rejects.toMatchObject({ code: 'path.read_only' })
    } finally {
      await fs.rm(base, { recursive: true, force: true })
    }
  })
})
