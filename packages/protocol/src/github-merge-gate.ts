/**
 * PR 合并 / 自动合并门槛：必须基于 PR head 上的实时检查，且 head 不得落后于 base。
 * 不单独依赖 mergeable_state 表示“检查已通过”。
 */
import type { GithubCheckConclusion, GithubPullRequest } from './github.js'

/** 这些结论不能视为 merge 安全（含 optional 被 skip 的检查）。 */
export const MERGE_BLOCKING_CHECK_CONCLUSIONS = new Set<GithubCheckConclusion>([
  'failure',
  'cancelled',
  'timed_out',
  'action_required',
  'skipped',
])

/** head 上的检查是否全部完成且成功（或 neutral）；空列表视为未通过。 */
export function pullRequestHeadChecksPass(pull: GithubPullRequest): boolean {
  if (pull.checks.length === 0) return false
  for (const check of pull.checks) {
    if (check.status !== 'completed') return false
    const conclusion = check.conclusion
    if (conclusion === undefined) return false
    if (MERGE_BLOCKING_CHECK_CONCLUSIONS.has(conclusion)) return false
    if (conclusion !== 'success' && conclusion !== 'neutral') return false // exhaustive for GithubCheckConclusion
  }
  return true
}

/**
 * head 是否已包含 base 尖端：需要 GitHub 提供的 base SHA，且不能处于 behind/unknown。
 * 仍应在主进程用 `merge-base --is-ancestor` 再确认一次后才真正 merge。
 */
export function pullRequestHeadUpToDateWithBase(pull: GithubPullRequest): boolean {
  if (pull.baseSha === undefined || pull.baseSha === '') return false
  if (pull.mergeableState === 'behind' || pull.mergeableState === 'unknown') return false
  return true
}

/** 开放中的 PR 是否满足合并 / 启用自动合并的全部条件。 */
export function pullRequestMergeEligible(pull: GithubPullRequest): boolean {
  if (pull.state !== 'open' || pull.draft) return false
  if (pull.mergeableState === 'dirty') return false
  return pullRequestHeadUpToDateWithBase(pull) && pullRequestHeadChecksPass(pull)
}

/** 推送后回检：与合并门槛相同，避免“陈旧 head 上的绿色检查”误判为通过。 */
export function pullRequestPushVerified(pull: GithubPullRequest): boolean {
  return pullRequestMergeEligible(pull)
}
