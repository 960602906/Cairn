/**
 * 改动集合并冲突报告（ADR-0067 §5，S-06）：把冲突路径与重做步骤组织成写入会话收件箱的请求消息。
 *
 * 报告会进入模型上下文：路径条数与正文都有上限，超出部分折叠成数量说明；不携带文件内容。
 */
import { SESSION_MESSAGE_CONTENT_MAX, SESSION_MESSAGE_TITLE_MAX } from '@cairn/protocol'
import { READ_FILE_TOOL, READ_MAIN_FILE_TOOL } from '@cairn/tools'

/** 正文里最多逐条列出的冲突路径数。 */
export const CONFLICT_REPORT_MAX_PATHS = 20
/** 列路径的字符预算，避免超长路径把重做指令挤出长度上限。 */
export const CONFLICT_REPORT_PATH_BUDGET = 1_600
/** 标题里最多点名的路径数。 */
export const CONFLICT_REPORT_TITLE_PATHS = 3

/** 冲突报告的合并目标。 */
export const ConflictReportTargets = {
  Main: 'main',
  Workspace: 'workspace',
} as const
export type ConflictReportTarget =
  (typeof ConflictReportTargets)[keyof typeof ConflictReportTargets]

/** 报告原因：首次合并冲突，或继续合并时主目录又被改过。 */
export const ConflictReportReasons = {
  Initial: 'initial',
  ChangedAgain: 'changed_again',
} as const
export type ConflictReportReason =
  (typeof ConflictReportReasons)[keyof typeof ConflictReportReasons]

export interface ConflictReportInput {
  readonly changeSetId: string
  readonly childRunId: string
  readonly paths: readonly string[]
  /** 改动集合并的目标根目录；决定用哪个工具读取最新版本。 */
  readonly target: ConflictReportTarget
  /** 默认 `initial`；继续合并被主目录新改动拒绝时为 `changed_again`。 */
  readonly reason?: ConflictReportReason
}

const instructions = (target: ConflictReportTarget) =>
  target === ConflictReportTargets.Main
    ? [
        'What to do:',
        `1. Read the current main-workspace version of each conflicted file with ${READ_MAIN_FILE_TOOL} (paths are relative to the project root). This records the version you saw as the base for the merge.`,
        '2. Re-apply your intended change in your own workspace/worktree on top of that version; keep the user’s edits unless they are clearly wrong.',
        '3. Tell the user the files are ready and to choose “continue merge” (apply the resolved version) on this same change set in the change-set review UI — do not create a new change set. If the main workspace changes again before then, the continue merge is refused and you will get another conflict report.',
      ]
    : [
        'What to do:',
        `1. Read the current version of each conflicted file with ${READ_FILE_TOOL} (paths are relative to your session workspace, which is the merge target here). This records the version you saw as the base for the merge.`,
        '2. Re-apply your intended change in your own workspace on top of that version; keep the user’s edits unless they are clearly wrong.',
        '3. Tell the user the files are ready and to choose “continue merge” (apply the resolved version) on this same change set in the change-set review UI — do not create a new change set. If the merge target changes again before then, the continue merge is refused and you will get another conflict report.',
      ]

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
  const targetName =
    input.target === ConflictReportTargets.Main ? 'the main workspace' : 'your session workspace'
  const header =
    input.reason === ConflictReportReasons.ChangedAgain
      ? `Continuing change set ${input.changeSetId} (run ${input.childRunId}) was refused because ${targetName} changed again after it was read; the resolved version was NOT written and these files stay in conflict:`
      : `Merging change set ${input.changeSetId} (run ${input.childRunId}) hit conflicts in ${targetName}: these files were NOT overwritten because the merge target changed relative to the change set baseline or the changes overlap.`
  const content = [
    header,
    '',
    ...instructions(input.target),
    '',
    `Conflicted files (${paths.length}):`,
    ...shown.map((path) => `- ${path}`),
    ...(hidden > 0 ? [`- … and ${hidden} more`] : []),
    '',
    'The user can also choose keep-main or manual resolution in the change-set review UI.',
  ].join('\n')
  return {
    title: title.slice(0, SESSION_MESSAGE_TITLE_MAX),
    content: content.slice(0, SESSION_MESSAGE_CONTENT_MAX),
  }
}
