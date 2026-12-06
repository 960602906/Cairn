import { describe, expect, it, vi } from 'vitest'
import { createToolRegistry, ToolError } from '@cairn/core'
import { RpcError } from '@cairn/protocol'
import {
  PR_CHECK_LOG_TOOL,
  PR_COMMENTS_TOOL,
  WATCH_BRANCH_TOOL,
  WATCH_PULL_REQUEST_TOOL,
  registerAutoFixReadTools,
  registerPullRequestWatchTool,
} from './autofix-tools.js'

const execute = (registry: ReturnType<typeof createToolRegistry>, name: string, input: unknown) =>
  registry.get(name)!.execute(input, undefined as never)

describe('autofix-tools', () => {
  it('registers watch_pull_request and forwards triggers and errors', async () => {
    const watch = vi.fn(async (input: { repo: string; prNumber: number }) => ({
      repo: input.repo,
      prNumber: input.prNumber,
    }))
    const registry = createToolRegistry()
    registerPullRequestWatchTool(registry, { watch })

    const watchTool = registry.get(WATCH_PULL_REQUEST_TOOL)!
    expect(watchTool.description).toContain('stop this session')
    expect(watchTool.description).toContain('poll checks')

    await expect(
      execute(registry, WATCH_PULL_REQUEST_TOOL, { repo: 'o/r', prNumber: 5, comment: true }),
    ).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: 'Watching o/r#5 in the background. Failing checks and merge conflicts will be repaired, committed, and pushed automatically. Do not investigate CI or fix this pull request in the current session.',
        },
      ],
    })
    expect(watch).toHaveBeenCalledWith({
      repo: 'o/r',
      prNumber: 5,
      triggers: ['ci', 'conflict', 'comment'],
    })

    watch.mockRejectedValueOnce(new RpcError('autofix.duplicate'))
    await expect(
      execute(registry, WATCH_PULL_REQUEST_TOOL, { repo: 'o/r', prNumber: 5 }),
    ).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: 'Already watching o/r#5 in the background. Do not investigate CI or fix this pull request in the current session.',
        },
      ],
    })

    watch.mockRejectedValueOnce(new RpcError('github.not_found'))
    await expect(
      execute(registry, WATCH_PULL_REQUEST_TOOL, { repo: 'o/r', prNumber: 5 }),
    ).rejects.toMatchObject({
      code: 'github.not_found',
      message: 'The pull request was not found. Check the repository and number.',
    })

    watch.mockRejectedValueOnce(new RpcError('github.network', { reason: 'timeout' }))
    await expect(
      execute(registry, WATCH_PULL_REQUEST_TOOL, { repo: 'o/r', prNumber: 5 }),
    ).rejects.toMatchObject({
      code: 'github.network',
      message: 'timeout',
    })

    watch.mockRejectedValueOnce('plain failure')
    await expect(
      execute(registry, WATCH_PULL_REQUEST_TOOL, { repo: 'o/r', prNumber: 5 }),
    ).rejects.toBeInstanceOf(ToolError)

    watch.mockRejectedValueOnce(new RpcError('unknown.code'))
    await expect(
      execute(registry, WATCH_PULL_REQUEST_TOOL, { repo: 'o/r', prNumber: 5 }),
    ).rejects.toMatchObject({ code: 'unknown.code', message: 'unknown.code' })
  })

  it('registers pr_check_log and pr_comments and formats results and errors', async () => {
    const checkLog = vi.fn(async () => ({
      checkRunId: 9,
      checkName: 'lint',
      totalChars: 20,
      offsetChars: 0,
      text: 'lint error',
      truncated: false,
    }))
    const comments = vi.fn(async () => ({
      comments: [
        {
          id: 1,
          author: 'ann',
          body: 'inline note',
          path: 'a.ts',
          line: 10,
          source: 'inline' as const,
        },
        { id: 2, author: 'bob', body: 'file note', path: 'b.ts', source: 'inline' as const },
        { id: 3, author: 'ci', body: 'summary' },
      ],
    }))
    const registry = createToolRegistry()
    registerAutoFixReadTools(registry, { checkLog, comments })

    await expect(
      execute(registry, PR_CHECK_LOG_TOOL, { checkName: 'lint', offsetChars: 0, maxChars: 100 }),
    ).resolves.toEqual({
      content: [
        { type: 'text', text: 'Check lint (id=9, offset=0/20, truncated=false):\nlint error' },
      ],
    })

    await expect(execute(registry, PR_COMMENTS_TOOL, {})).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: '- [inline] @ann (a.ts:10): inline note\n- [inline] @bob (b.ts): file note\n- @ci: summary',
        },
      ],
    })

    comments.mockResolvedValueOnce({ comments: [] })
    await expect(execute(registry, PR_COMMENTS_TOOL, {})).resolves.toEqual({
      content: [{ type: 'text', text: 'No comments on this pull request.' }],
    })

    checkLog.mockRejectedValueOnce(new Error('log failed'))
    await expect(execute(registry, PR_CHECK_LOG_TOOL, {})).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'log failed',
    })

    comments.mockRejectedValueOnce(new RpcError('autofix.not_auto_fix'))
    await expect(execute(registry, PR_COMMENTS_TOOL, {})).rejects.toMatchObject({
      code: 'autofix.not_auto_fix',
    })
  })

  it('registers watch_branch for pure-git repositories and handles duplicates and errors', async () => {
    const watch = vi.fn(async (input: { branch?: string; verifyCommand?: string }) => ({
      repo: 'private-app',
      branch: input.branch ?? 'feat/offline',
    }))
    const registry = createToolRegistry()
    registerPullRequestWatchTool(registry, { watch })

    await expect(
      execute(registry, WATCH_BRANCH_TOOL, {
        branch: 'feat/offline',
        baseBranch: 'main',
        verifyCommand: 'pnpm test',
      }),
    ).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: 'Watching Git branch private-app:feat/offline in the background: conflicts and "pnpm test" will be repaired and pushed automatically.',
        },
      ],
    })
    expect(watch).toHaveBeenCalledWith({
      branch: 'feat/offline',
      baseBranch: 'main',
      verifyCommand: 'pnpm test',
      triggers: ['ci', 'conflict'],
    })

    await expect(execute(registry, WATCH_BRANCH_TOOL, { repo: 'custom/repo' })).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: 'Watching Git branch private-app:feat/offline in the background: conflicts will be repaired and pushed automatically.',
        },
      ],
    })

    watch.mockRejectedValueOnce(new RpcError('autofix.duplicate'))
    await expect(execute(registry, WATCH_BRANCH_TOOL, { branch: 'feat/offline' })).resolves.toEqual(
      {
        content: [
          { type: 'text', text: 'Already watching branch feat/offline in the background.' },
        ],
      },
    )

    watch.mockRejectedValueOnce(new RpcError('autofix.duplicate'))
    await expect(execute(registry, WATCH_BRANCH_TOOL, {})).resolves.toEqual({
      content: [
        { type: 'text', text: 'Already watching branch current branch in the background.' },
      ],
    })

    watch.mockRejectedValueOnce(new Error('not a git repo'))
    await expect(execute(registry, WATCH_BRANCH_TOOL, {})).rejects.toMatchObject({
      code: 'tool.execution_failed',
      message: 'not a git repo',
    })
  })
})
