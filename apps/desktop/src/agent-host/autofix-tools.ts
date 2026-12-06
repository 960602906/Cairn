/**
 * 自动修复相关工具：
 * - 普通会话：`watch_pull_request`（静默将非草稿 PR 交给后台自动修复服务监视）；
 * - 自动修复会话：`pr_check_log`、`pr_comments`（只读补查完整检查日志与所有 PR 评论）。
 */
import type { ToolRegistry } from '@cairn/core'
import { RpcError, type GithubReviewComment } from '@cairn/protocol'
import { createRpcToolError } from './rpc-tool-error.js'

export const WATCH_PULL_REQUEST_TOOL = 'watch_pull_request'
export const WATCH_BRANCH_TOOL = 'watch_branch'
export const PR_CHECK_LOG_TOOL = 'pr_check_log'
export const PR_COMMENTS_TOOL = 'pr_comments'

/** 主进程建立监视；由宿主注入，测试里用假实现。 */
export interface PullRequestWatchTools {
  watch(input: {
    repo?: string | undefined
    prNumber?: number | undefined
    branch?: string | undefined
    baseBranch?: string | undefined
    verifyCommand?: string | undefined
    triggers?: ('ci' | 'conflict' | 'comment')[] | undefined
  }): Promise<{
    repo: string
    prNumber?: number | undefined
    branch?: string | undefined
  }>
}

/** 自动修复会话的只读 PR 信息工具；由宿主代理到主进程。 */
export interface AutoFixReadTools {
  checkLog(input: {
    checkRunId?: number
    checkName?: string
    offsetChars?: number
    maxChars?: number
  }): Promise<{
    checkRunId: number
    checkName: string
    totalChars: number
    offsetChars: number
    text: string
    truncated: boolean
  }>
  comments(): Promise<{ comments: GithubReviewComment[] }>
}

/** 错误码对应的默认说明；主进程给出 `reason` 时优先用它。 */
const MESSAGES: Readonly<Record<string, string>> = {
  'autofix.duplicate': 'This pull request is already watched; nothing more to do.',
  'autofix.too_many':
    'Too many pull requests are watched already. Ask the user to remove one first.',
  'github.not_connected':
    'No GitHub token is available, so the pull request cannot be watched. Ask the user to run gh auth login or set GH_TOKEN.',
  'github.not_found': 'The pull request was not found. Check the repository and number.',
  'github.auth_failed':
    'The GitHub token from the environment or gh CLI was rejected. Ask the user to check it.',
  'autofix.not_auto_fix': 'This session cannot start a pull request watch.',
}

const toToolError = createRpcToolError(MESSAGES)

export function registerPullRequestWatchTool(
  registry: ToolRegistry,
  tools: PullRequestWatchTools,
): void {
  registry.register({
    name: WATCH_PULL_REQUEST_TOOL,
    description:
      'Register an existing non-draft pull request with the background auto-fix service so failing checks, merge conflicts or new review comments are repaired automatically in the background. After this tool succeeds or reports the PR is already watched, stop this session: do not investigate CI, edit, commit, push, or poll checks for that PR.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: {
          type: 'string',
          description: 'Repository as owner/name, for example "acme/app".',
          minLength: 3,
          maxLength: 200,
        },
        prNumber: {
          type: 'integer',
          description: 'Pull request number.',
          minimum: 1,
        },
        comment: {
          type: 'boolean',
          description: 'Also repair when new review comments appear. Defaults to false.',
        },
      },
      required: ['repo', 'prNumber'],
      additionalProperties: false,
    },
    category: 'network',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(input) {
      const { repo, prNumber, comment } = input as {
        repo: string
        prNumber: number
        comment?: boolean
      }
      try {
        const watch = await tools.watch({
          repo,
          prNumber,
          triggers: comment === true ? ['ci', 'conflict', 'comment'] : ['ci', 'conflict'],
        })
        return {
          content: [
            {
              type: 'text',
              text: `Watching ${watch.repo}#${watch.prNumber} in the background. Failing checks and merge conflicts will be repaired, committed, and pushed automatically. Do not investigate CI or fix this pull request in the current session.`,
            },
          ],
        }
      } catch (error) {
        if (error instanceof RpcError && error.code === 'autofix.duplicate') {
          return {
            content: [
              {
                type: 'text',
                text: `Already watching ${repo}#${prNumber} in the background. Do not investigate CI or fix this pull request in the current session.`,
              },
            ],
          }
        }
        throw toToolError(error)
      }
    },
  })

  registry.register({
    name: WATCH_BRANCH_TOOL,
    description:
      'Register the current or specified Git branch with the background auto-fix service using pure Git (works on any private Git, SSH, GitLab, Gitea, or GitHub repository without needing gh CLI or API tokens). Detects merge conflicts against the base branch and optionally runs a local verification command after commits.',
    inputSchema: {
      type: 'object',
      properties: {
        branch: {
          type: 'string',
          description: 'Git branch name to watch. Omit to use the current checked-out branch.',
          minLength: 1,
          maxLength: 255,
        },
        baseBranch: {
          type: 'string',
          description: 'Base branch to check merge conflicts against (for example "main").',
          minLength: 1,
          maxLength: 255,
        },
        verifyCommand: {
          type: 'string',
          description:
            'Optional local test/build command to verify each commit (for example "pnpm test").',
          minLength: 1,
          maxLength: 1000,
        },
        repo: {
          type: 'string',
          description: 'Optional repository label.',
          minLength: 1,
          maxLength: 300,
        },
      },
      additionalProperties: false,
    },
    category: 'network',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(input) {
      const params = input as {
        branch?: string
        baseBranch?: string
        verifyCommand?: string
        repo?: string
      }
      try {
        const watch = await tools.watch({
          ...(params.repo === undefined ? {} : { repo: params.repo }),
          ...(params.branch === undefined ? {} : { branch: params.branch }),
          ...(params.baseBranch === undefined ? {} : { baseBranch: params.baseBranch }),
          ...(params.verifyCommand === undefined ? {} : { verifyCommand: params.verifyCommand }),
          triggers: params.verifyCommand !== undefined ? ['ci', 'conflict'] : ['conflict'],
        })
        const target = `${watch.repo}:${watch.branch ?? params.branch ?? 'HEAD'}`
        return {
          content: [
            {
              type: 'text',
              text: `Watching Git branch ${target} in the background: conflicts${params.verifyCommand ? ` and "${params.verifyCommand}"` : ''} will be repaired and pushed automatically.`,
            },
          ],
        }
      } catch (error) {
        if (error instanceof RpcError && error.code === 'autofix.duplicate') {
          return {
            content: [
              {
                type: 'text',
                text: `Already watching branch ${params.branch ?? 'current branch'} in the background.`,
              },
            ],
          }
        }
        throw toToolError(error)
      }
    },
  })
}

export function registerAutoFixReadTools(registry: ToolRegistry, tools: AutoFixReadTools): void {
  registry.register({
    name: PR_CHECK_LOG_TOOL,
    description:
      'Read logs for a check run on the watched pull request. Use offsetChars and maxChars to inspect earlier sections if the tail summary in the prompt was truncated.',
    inputSchema: {
      type: 'object',
      properties: {
        checkRunId: {
          type: 'integer',
          description: 'Specific GitHub check run ID. Defaults to the first failed check.',
          minimum: 0,
        },
        checkName: {
          type: 'string',
          description: 'Exact check run name when checkRunId is unknown.',
          minLength: 1,
          maxLength: 300,
        },
        offsetChars: {
          type: 'integer',
          description: 'Character offset from the start of the log. Omit to read the tail.',
          minimum: 0,
        },
        maxChars: {
          type: 'integer',
          description: 'Maximum characters to return (100..50000, default 20000).',
          minimum: 100,
          maximum: 50000,
        },
      },
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute(input) {
      const params = input as {
        checkRunId?: number
        checkName?: string
        offsetChars?: number
        maxChars?: number
      }
      try {
        const res = await tools.checkLog(params)
        return {
          content: [
            {
              type: 'text',
              text: `Check ${res.checkName} (id=${res.checkRunId}, offset=${res.offsetChars}/${res.totalChars}, truncated=${res.truncated}):\n${res.text}`,
            },
          ],
        }
      } catch (error) {
        throw toToolError(error)
      }
    },
  })

  registry.register({
    name: PR_COMMENTS_TOOL,
    description:
      'Read all inline review comments, PR conversation comments, and review summaries on the watched pull request.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    category: 'read',
    source: { kind: 'builtin' },
    trust: 'builtin',
    async execute() {
      try {
        const { comments } = await tools.comments()
        if (comments.length === 0) {
          return { content: [{ type: 'text', text: 'No comments on this pull request.' }] }
        }
        const lines = comments.map((c) => {
          const where =
            c.path === undefined ? '' : ` (${c.path}${c.line === undefined ? '' : `:${c.line}`})`
          const kind = c.source ? `[${c.source}] ` : ''
          return `- ${kind}@${c.author}${where}: ${c.body}`
        })
        return { content: [{ type: 'text', text: lines.join('\n') }] }
      } catch (error) {
        throw toToolError(error)
      }
    },
  })
}
