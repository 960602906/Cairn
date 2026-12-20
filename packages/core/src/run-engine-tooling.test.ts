import { describe, expect, it } from 'vitest'
import { EventTypes } from '@cairn/protocol'
import {
  executeToolCall,
  type RunEngineToolingContext,
  type ToolingApprovalState,
} from './run-engine-tooling.js'
import type { ToolPipeline } from './tool-pipeline.js'

describe('run-engine-tooling image persistence（M13-07）', () => {
  it('keeps base64 out of tool.completed events while returning it in memory', async () => {
    const events: { type: string; payload: Record<string, unknown> }[] = []
    const image = {
      type: 'image' as const,
      blobRef: 'a'.repeat(64),
      mimeType: 'image/png',
      data: 'BASE64DATA',
    }
    const pipeline: ToolPipeline = {
      async run() {
        return {
          status: 'ok',
          content: [{ type: 'text', text: 'preview ready' }, image],
          truncated: false,
        }
      },
    }
    const ctx = {
      options: { toolPipeline: pipeline },
      state: () => 'tooling',
      turn: () => undefined,
      now: () => 1_000,
      emit: (type: string, payload: Record<string, unknown>) => events.push({ type, payload }),
      transition: () => undefined,
    } as unknown as RunEngineToolingContext
    const approval: ToolingApprovalState = { approvalsPending: 0 }
    const result = await executeToolCall(
      ctx,
      approval,
      { id: 'c1', name: 'browser_preview', input: { url: 'http://localhost:3000' } },
      new AbortController().signal,
      () => undefined,
    )
    expect(result.content[1]).toEqual(image)
    const completed = events.find((event) => event.type === EventTypes.TOOL_COMPLETED)
    expect(completed?.payload.output).toEqual([
      { type: 'text', text: 'preview ready' },
      { type: 'image', blobRef: image.blobRef, mimeType: 'image/png' },
    ])
    expect(JSON.stringify(completed)).not.toContain('BASE64DATA')
  })
})
