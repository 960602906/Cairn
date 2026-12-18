/**
 * 改动集合并冲突报告（ADR-0067 §5，S-06）：把冲突路径与重做步骤组织成写入会话收件箱的请求消息。
 *
 * 报告会进入模型上下文：路径条数与正文都有上限，超出部分折叠成数量说明；不携带文件内容。
 */
import { SESSION_MESSAGE_CONTENT_MAX, SESSION_MESSAGE_TITLE_MAX } from '@cairn/protocol'

/** 正文里最多逐条列出的冲突路径数。 */
export const CONFLICT_REPORT_MAX_PATHS = 20
/** 列路径的字符预算，避免超长路径把重做指令挤出长度上限。 */
export const CONFLICT_REPORT_PATH_BUDGET = 1_600
/** 标题里最多点名的路径数。 */
export const CONFLICT_REPORT_TITLE_PATHS = 3

export interface ConflictReportInput {
  readonly changeSetId: string
  readonly childRunId: string
  readonly paths: readonly string[]
}

export function buildConflictReport(input: ConflictReportInput): {
  readonly title: string
  readonly content: string
} {
  const paths = input.paths
  const shown: string[] = []
  let used = 0
  for (const path of paths.slice(0, CONFLICT_REPORT_MAX_PATHS)) {
    if (shown.length > 0 && used + path.length > CONFLICT_REPORT_PATH_BUDGET) break
    shown.push(path)
    used += path.length + 3
  }
  const hidden = paths.length - shown.length
  const titlePaths = paths.slice(0, CONFLICT_REPORT_TITLE_PATHS).join(', ')
  const moreInTitle = paths.length > CONFLICT_REPORT_TITLE_PATHS
  const title = `Merge conflict in ${paths.length} file${paths.length === 1 ? '' : 's'}: ${titlePaths}${
    moreInTitle ? ` (+${paths.length - CONFLICT_REPORT_TITLE_PATHS} more)` : ''
  }`
  const content = [
    `Merging change set ${input.changeSetId} (run ${input.childRunId}) into the main workspace hit conflicts: the main workspace changed these files after the change set was based, so they were NOT overwritten.`,
    '',
    `Conflicted files (${paths.length}):`,
    ...shown.map((path) => `- ${path}`),
    ...(hidden > 0 ? [`- … and ${hidden} more`] : []),
    '',
    'What to do:',
    '1. Read the current main-workspace version of each conflicted file with read_main_file (paths are relative to the project root).',
    '2. Re-apply your intended change in your own workspace/worktree on top of the main version; keep the user’s edits unless they are clearly wrong.',
    '3. Generate a new change set and apply it again. Do not try to overwrite the conflicted files directly.',
    '',
    'The user can still choose keep-main, take-child (requires approval), or manual resolution in the change-set review UI.',
  ].join('\n')
  return {
    title: title.slice(0, SESSION_MESSAGE_TITLE_MAX),
    content: content.slice(0, SESSION_MESSAGE_CONTENT_MAX),
  }
}
