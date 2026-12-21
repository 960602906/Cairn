import { describe, expect, it } from 'vitest'
import type { TFunction } from '@cairn/i18n'
import {
  describeToolCall,
  filePathForTool,
  formatInput,
  previewLines,
  summarizeInput,
} from './tool-timeline-model.js'

const t = ((key: string, params?: Record<string, unknown>) =>
  params === undefined ? key : `${key}:${JSON.stringify(params)}`) as TFunction

describe('tool timeline model', () => {
  it('summarizes common fields and falls back to JSON', () => {
    expect(summarizeInput({ command: 'npm test' })).toBe('npm test')
    expect(summarizeInput({ name: 'a'.repeat(200) })).toHaveLength(120)
    expect(summarizeInput('plain')).toBe('"plain"')
    const circular: Record<string, unknown> = {}
    circular['self'] = circular
    expect(summarizeInput(circular)).toContain('[object Object]')
  })

  it('formats input and handles circular values', () => {
    expect(formatInput({ a: 1 })).toContain('"a": 1')
    const circular: Record<string, unknown> = {}
    circular['self'] = circular
    expect(formatInput(circular)).toBe('[object Object]')
  })

  it('previews the start or end and reports omitted lines', () => {
    expect(previewLines('a\nb\nc', 'start', 2)).toEqual({ lines: 'a\nb', omitted: 1 })
    expect(previewLines('a\nb\nc', 'end', 2)).toEqual({ lines: 'b\nc', omitted: 1 })
    expect(previewLines('a', 'start')).toEqual({ lines: 'a', omitted: 0 })
  })

  it('describes plan, task list, delegate, agent and unknown tools', () => {
    expect(describeToolCall('propose_plan', { goal: 'ship it' }, t)).toMatchObject({
      object: 'ship it',
      plain: true,
    })
    expect(describeToolCall('create_task_list', { title: 'Steps' }, t)).toMatchObject({
      object: 'Steps',
      plain: true,
    })
    expect(
      describeToolCall('delegate', { agent: 'builtin.explorer', task: 'find' }, t, {
        formatAgentId: (id) => id.toUpperCase(),
      }),
    ).toMatchObject({ object: 'BUILTIN.EXPLORER · find', plain: true })
    expect(describeToolCall('list_agents', { agentId: 'x' }, t)).toMatchObject({ object: 'x' })
    expect(describeToolCall('list_mcp_servers', {}, t)).toMatchObject({
      action: 'tool.action.list_mcp_servers',
      object: '',
      plain: true,
    })
    expect(describeToolCall('create_mcp_server', { name: 'Linear' }, t)).toMatchObject({
      action: 'tool.action.create_mcp_server',
      object: 'Linear',
      plain: true,
    })
    expect(describeToolCall('get_mcp_server', { serverId: 'srv-1' }, t)).toMatchObject({
      object: 'srv-1',
      plain: true,
    })
    expect(describeToolCall('custom_tool', { path: 'a.ts' }, t)).toMatchObject({
      action: 'custom_tool',
      object: 'a.ts',
    })
    expect(describeToolCall('load_skill', { name: 'demo' }, t)).toMatchObject({ plain: true })
  })

  it('finds file paths only for file tools', () => {
    expect(filePathForTool('read_file', { path: 'a.ts' })).toBe('a.ts')
    expect(filePathForTool('read_file', { path: '' })).toBeUndefined()
    expect(filePathForTool('run_command', { path: 'a.ts' })).toBeUndefined()
  })
})
