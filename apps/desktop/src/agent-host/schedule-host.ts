/**
 * 宿主侧注册定时任务工具（ADR-0053）。
 */
import { registerScheduleTools, type ToolRegistry } from '@cairn/core'
import type { MainForHost, HostForMain, RpcEndpoint } from '@cairn/protocol'

export function registerScheduleToolsFromEndpoint(
  registry: ToolRegistry,
  init: { readonly mode: 'interactive' | 'unattended'; readonly workspacePath: string },
  endpoint: Pick<RpcEndpoint<typeof HostForMain, typeof MainForHost>, 'request'>,
): void {
  registerScheduleTools(registry, {
    mode: init.mode === 'interactive' ? 'interactive' : 'unattended',
    defaultProjectPath: init.workspacePath,
    list: () => endpoint.request('host.schedule.list', {}),
    preview: (spec) => endpoint.request('host.schedule.preview', { spec }),
    create: (input) => endpoint.request('host.schedule.create', input),
    update: (input) => endpoint.request('host.schedule.update', input),
    remove: async (taskId) => {
      await endpoint.request('host.schedule.remove', { taskId })
    },
    setEnabled: (taskId, enabled) =>
      endpoint.request('host.schedule.setEnabled', { taskId, enabled }),
  })
}
