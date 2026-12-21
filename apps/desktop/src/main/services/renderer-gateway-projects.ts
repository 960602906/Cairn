/** 项目相关 IPC 注册（M11-06 从 renderer-gateway.ts 拆出，控制单文件规模）。 */
import type { GitLogCommands } from './git-log-service.js'
import type { HookService } from './hook-service.js'
import type { ProjectCommands } from './project-service.js'
import { RpcError, type ProjectSummary } from '@cairn/protocol'
import type { RpcEndpoint } from '@cairn/protocol'
import type { MainForRenderer, RendererForMain } from '@cairn/protocol'
import { untrustedWorkspaceTrust, type WorkspaceTrustCommands } from './workspace-trust-service.js'

type GatewayEndpoint = Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>

export function registerProjectGatewayHandlers(options: {
  readonly endpoint: GatewayEndpoint
  readonly projects: ProjectCommands
  readonly workspaceTrust?: WorkspaceTrustCommands | undefined
  readonly hooks?: HookService | undefined
  readonly requireGitLog: () => GitLogCommands
  readonly onProjectUpdated: (project: ProjectSummary) => void
}): void {
  const { endpoint, projects, onProjectUpdated, requireGitLog } = options
  const trust = options.workspaceTrust ?? untrustedWorkspaceTrust
  const requireHooks = (): HookService => {
    if (!options.hooks) throw new RpcError('hooks.unavailable')
    return options.hooks
  }

  endpoint.handle('project.list', () => projects.list())
  endpoint.handle('project.open', () => projects.open())
  endpoint.handle('project.gitInfo', (params) => projects.gitInfo(params))
  endpoint.handle('project.gitCheckout', (params) => projects.gitCheckout(params))
  endpoint.handle('project.gitCreateBranch', (params) => projects.gitCreateBranch(params))
  endpoint.handle('project.gitPull', (params) => projects.gitPull(params))
  endpoint.handle('project.gitPush', (params) => projects.gitPush(params))
  endpoint.handle('project.pickDirectory', () => projects.pickDirectory())
  endpoint.handle('project.clone', (params) => projects.clone(params))
  endpoint.handle('project.update', (params) => {
    const project = projects.update(params)
    onProjectUpdated(project)
    return project
  })
  endpoint.handle('project.remove', (params) => projects.remove(params))
  endpoint.handle('project.addFolder', (params) => {
    const project = projects.addFolder(params)
    onProjectUpdated(project)
    return project
  })
  endpoint.handle('project.removeFolder', (params) => {
    const project = projects.removeFolder(params)
    onProjectUpdated(project)
    return project
  })
  endpoint.handle('project.configStatus', (params) => trust.configStatus(params))
  endpoint.handle('project.gitLog', (params) => requireGitLog().log(params))
  endpoint.handle('project.gitWorkingStatus', (params) => requireGitLog().workingStatus(params))
  endpoint.handle('project.gitCommitDetail', (params) => requireGitLog().commitDetail(params))
  endpoint.handle('project.gitFileDiff', (params) => requireGitLog().fileDiff(params))
  endpoint.handle('hooks.status', (params) => requireHooks().status(params))
  endpoint.handle('hooks.trust', (params) => requireHooks().trust(params))
  endpoint.handle('hooks.revoke', (params) => requireHooks().revoke(params))
  endpoint.handle('hooks.test', (params) => requireHooks().test(params))
}
