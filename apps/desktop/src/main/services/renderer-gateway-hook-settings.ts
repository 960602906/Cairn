/** Hooks 设置页 IPC（M13-04）；与 M14 `HookService` 生命周期 RPC 分离。 */
import type { HookCommands } from './renderer-gateway-commands.js'
import type { RpcEndpoint } from '@cairn/protocol'
import type { MainForRenderer, RendererForMain } from '@cairn/protocol'

type GatewayEndpoint = Pick<RpcEndpoint<typeof MainForRenderer, typeof RendererForMain>, 'handle'>

export function registerHookSettingsHandlers(
  endpoint: GatewayEndpoint,
  hookSettings: HookCommands,
): void {
  endpoint.handle('hooks.list', (params) => hookSettings.list(params))
  endpoint.handle('hooks.setEnabled', (params) => hookSettings.setEnabled(params))
  endpoint.handle('hooks.revealFile', (params) => hookSettings.revealFile(params))
}
