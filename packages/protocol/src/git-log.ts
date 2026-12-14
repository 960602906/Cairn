/**
 * 只读 Git 提交图与提交详情协议（ADR-0060）：
 * - 主进程基于 `git log --topo-order --parents` 计算每行的分支轨道（`GitGraphRow`），并排除
 *   `refs/cairn/*` 内部检查点引用；
 * - 汇总工作区未提交改动计数（`GitWorkingSummary`），支持按需展开某次提交或工作区改动的单文件前后全文供
 *   `DiffCard` 渲染。
 */
import { z } from 'zod'
import { FileChangeKind } from './changes.js'
import { Id, Timestamp } from './common.js'

export const GIT_LOG_PAGE_SIZE_DEFAULT = 200
export const GIT_LOG_PAGE_SIZE_MAX = 500
/** 代表工作区未提交改动的虚拟修订标识。 */
export const GIT_WORKING_TREE_REF = 'WORKING'

const NonNegativeInt = z.number().int().nonnegative()

export const GitRefKind = z.enum(['head', 'branch', 'remote', 'tag'])
export type GitRefKind = z.infer<typeof GitRefKind>

export const GitRefBadge = z.object({
  name: z.string().min(1).max(255),
  kind: GitRefKind,
  current: z.boolean().optional(),
})
export type GitRefBadge = z.infer<typeof GitRefBadge>

export const GitGraphRail = z.object({
  col: NonNegativeInt,
  color: NonNegativeInt,
  top: z.boolean(),
  bottom: z.boolean(),
})
export type GitGraphRail = z.infer<typeof GitGraphRail>

export const GitGraphEdge = z.object({
  fromCol: NonNegativeInt,
  toCol: NonNegativeInt,
  direction: z.enum(['in', 'out']),
  color: NonNegativeInt,
})
export type GitGraphEdge = z.infer<typeof GitGraphEdge>

export const GitGraphRow = z.object({
  lane: NonNegativeInt,
  color: NonNegativeInt,
  rails: z.array(GitGraphRail),
  edges: z.array(GitGraphEdge),
})
export type GitGraphRow = z.infer<typeof GitGraphRow>

export const GitSessionLink = z.object({
  sessionId: Id,
  title: z.string().max(255),
})
export type GitSessionLink = z.infer<typeof GitSessionLink>

export const GitCommitItem = z.object({
  sha: z.string().regex(/^[0-9a-f]{40,64}$/i),
  shortSha: z.string().min(7).max(16),
  parents: z.array(z.string().regex(/^[0-9a-f]{40,64}$/i)),
  subject: z.string(),
  authorName: z.string(),
  authorEmail: z.string(),
  /** 作者邮箱小写去空白后的 MD5（十六进制），用于着色与可选的 Gravatar。 */
  avatarHash: z.string().regex(/^[0-9a-f]{32}$/),
  authoredAt: Timestamp,
  refs: z.array(GitRefBadge),
  graph: GitGraphRow,
  /** 若该提交发生在某个 Cairn 会话活跃运行期间，关联该会话以便跳回（ADR-0060）。 */
  session: GitSessionLink.optional(),
})
export type GitCommitItem = z.infer<typeof GitCommitItem>

export const GitWorkingSummary = z.object({
  staged: NonNegativeInt,
  unstaged: NonNegativeInt,
  untracked: NonNegativeInt,
  total: NonNegativeInt,
})
export type GitWorkingSummary = z.infer<typeof GitWorkingSummary>

export const GitLogResult = z.object({
  isRepo: z.boolean(),
  currentBranch: z.string().optional(),
  branches: z.array(z.string()),
  /** 若远端为 GitHub / GitLab / Gitee HTTPS 可推导地址，给出形如 `https://github.com/o/r/commit/` 的前缀。 */
  remoteCommitUrlPrefix: z.string().url().optional(),
  working: GitWorkingSummary,
  commits: z.array(GitCommitItem),
  hasMore: z.boolean(),
})
export type GitLogResult = z.infer<typeof GitLogResult>

export const GitChangedFile = z.object({
  path: z.string().min(1).max(4096),
  oldPath: z.string().min(1).max(4096).optional(),
  kind: FileChangeKind,
  added: NonNegativeInt,
  removed: NonNegativeInt,
  binary: z.boolean().optional(),
})
export type GitChangedFile = z.infer<typeof GitChangedFile>

/** 工作区单文件状态短码：M 修改、A 新增、D 删除、R 重命名、C 复制、U 冲突、? 未跟踪。 */
export const GitWorkingFileCode = z.enum(['M', 'A', 'D', 'R', 'C', 'U', '?'])
export type GitWorkingFileCode = z.infer<typeof GitWorkingFileCode>

export const GitWorkingFile = z.object({
  path: z.string().min(1).max(4096),
  oldPath: z.string().min(1).max(4096).optional(),
  kind: FileChangeKind,
  code: GitWorkingFileCode,
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
  added: NonNegativeInt,
  removed: NonNegativeInt,
  binary: z.boolean().optional(),
})
export type GitWorkingFile = z.infer<typeof GitWorkingFile>

export const GitWorkingStatusResult = z.object({
  isRepo: z.boolean(),
  currentBranch: z.string().optional(),
  working: GitWorkingSummary,
  files: z.array(GitWorkingFile),
})
export type GitWorkingStatusResult = z.infer<typeof GitWorkingStatusResult>

export const GitCommitDetail = z.object({
  sha: z.string().min(1).max(64),
  message: z.string().optional(),
  authorName: z.string().optional(),
  authorEmail: z.string().optional(),
  authoredAt: Timestamp.optional(),
  files: z.array(GitChangedFile),
})
export type GitCommitDetail = z.infer<typeof GitCommitDetail>

export const GitFileDiffResult = z.discriminatedUnion('state', [
  z.object({
    state: z.literal('ready'),
    before: z.string(),
    after: z.string(),
  }),
  z.object({ state: z.literal('binary') }),
  z.object({ state: z.literal('too_large') }),
])
export type GitFileDiffResult = z.infer<typeof GitFileDiffResult>
