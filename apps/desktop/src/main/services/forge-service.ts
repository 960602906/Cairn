/**
 * 统一可选代码托管平台分发：按仓库 host 或环境凭据选择 GitHub / GitHub Enterprise / GitLab。
 * 当目标仓库只是普通私有 Git 或未配置平台凭据时，自动修复服务会优雅退回到纯 Git 底座。
 */
import { GithubErrorCode, RpcError } from '@cairn/protocol'
import type { GithubService, GithubTokenResolver } from './github-service.js'

export interface ForgeRouterOptions {
  readonly github: GithubService
  readonly gitlab: GithubService
  readonly hasGithubToken?: GithubTokenResolver
  readonly hasGitlabToken?: GithubTokenResolver
  readonly forcedGithubApi?: boolean
}

export function createForgeService(options: ForgeRouterOptions): GithubService {
  const pick = async (host?: string): Promise<GithubService> => {
    const normalized = host?.trim().toLowerCase()
    if (options.forcedGithubApi || normalized === undefined || normalized === 'github.com') {
      return options.github
    }
    if (normalized.includes('gitlab')) return options.gitlab
    if (normalized.includes('github')) return options.github
    const [gl, gh] = await Promise.all([
      options.hasGitlabToken?.(normalized),
      options.hasGithubToken?.(normalized),
    ])
    if (gl) return options.gitlab
    if (gh) return options.github
    throw new RpcError(GithubErrorCode.NotConnected)
  }

  return {
    async pullRequest(input) {
      return (await pick(input.host)).pullRequest(input)
    },
    async commitCheckRuns(input) {
      return (await pick(input.host)).commitCheckRuns(input)
    },
    async mergePullRequest(input) {
      return (await pick(input.host)).mergePullRequest(input)
    },
    async enablePullRequestAutoMerge(input) {
      return (await pick(input.host)).enablePullRequestAutoMerge(input)
    },
    async checkLog(input) {
      return (await pick(input.host)).checkLog(input)
    },
    async reviewComments(input) {
      return (await pick(input.host)).reviewComments(input)
    },
    async allComments(input) {
      const svc = await pick(input.host)
      return (svc.allComments ?? svc.reviewComments)(input)
    },
    async openPullRequestByBranch(input) {
      return (await pick(input.host)).openPullRequestByBranch?.(input)
    },
  }
}
