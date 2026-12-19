/**
 * 自定义斜杠命令的渲染层 IPC 处理器（M13-02，从 `renderer-gateway.ts` 拆出）。
 */
import type { Handler } from './renderer-gateway-session-commands.js'
import type { SlashCommandCommands } from './slash-command-service.js'

type SlashCommandMethods = 'slashCommand.list'

export function registerSlashCommandHandlers(
  endpoint: {
    handle: <M extends SlashCommandMethods>(method: M, handler: Handler<M>) => void
  },
  slashCommands: SlashCommandCommands,
): void {
  endpoint.handle('slashCommand.list', (params) => slashCommands.list(params))
}
