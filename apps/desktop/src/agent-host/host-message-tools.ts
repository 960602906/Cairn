/**
 * 宿主侧的跨会话消息（ADR-0067）：`send_message` 工具与收件箱读取。
 *
 * 从这里拆出，避免 `host.ts` 继续膨胀；运行时只注入端点与工具注册表。
 * 主进程负责同项目寻址校验、落库与事件；宿主把拒绝原因转成工具错误交给模型。
 */
import {
  createSendMessageTool,
  formatInboxContext,
  ToolError,
  ToolErrorCode,
  type MessageTarget,
  type SendMessageInput,
  type ToolRegistry,
} from '@cairn/core'
import {
  RpcError,
  type HostForMain,
  type MainForHost,
  type RpcEndpoint,
  type SessionMessage,
} from '@cairn/protocol'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

export interface MessageClient {
  targets(): Promise<{ readonly targets: readonly MessageTarget[] }>
  send(input: SendMessageInput): Promise<{ messageId: string }>
  inbox(): Promise<{ readonly messages: readonly SessionMessage[]; readonly hasMore: boolean }>
  markRead(messageIds: readonly string[]): Promise<void>
}

/** 把主进程的拒绝原因转成模型能读懂的短语。 */
function messageReason(error: RpcError): string {
  switch (error.code) {
    case 'session_message.target_not_found':
      return 'the target session does not exist or is archived'
    case 'session_message.cross_project':
      return 'the target session belongs to another project'
    case 'session_message.self_send':
      return 'you cannot send a message to your own session'
    default:
      return error.code
  }
}

export function createMessageClient(endpoint: Pick<HostEndpoint, 'request'>): MessageClient {
  return {
    targets: () => endpoint.request('host.messages.targets', {}),
    async send(input) {
      try {
        return await endpoint.request('host.messages.send', {
          toSessionId: input.toSessionId,
          kind: input.kind,
          ...(input.title === undefined ? {} : { title: input.title }),
          content: input.content,
          ...(input.replyToMessageId === undefined
            ? {}
            : { replyToMessageId: input.replyToMessageId }),
        })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Message was not sent: ${messageReason(error)}.`,
          { code: error.code },
        )
      }
    },
    inbox: () => endpoint.request('host.messages.inbox', {}),
    async markRead(messageIds) {
      await endpoint.request('host.messages.read', { messageIds: [...messageIds] })
    },
  }
}

export interface MessageToolRegistration {
  readonly registry: ToolRegistry
  readonly client: MessageClient
  readonly onError: (error: unknown) => void
}

/**
 * 登记 `send_message` 工具。主进程没有消息接口（旧版本）时不登记；
 * 目标会话列表在宿主启动时读取一次，列在工具说明里。
 */
export async function registerMessageTools(
  options: MessageToolRegistration,
): Promise<{ enabled: boolean }> {
  let targets: readonly MessageTarget[]
  try {
    targets = (await options.client.targets()).targets
  } catch (error) {
    if (error instanceof RpcError && error.code === 'rpc.method_not_found')
      return { enabled: false }
    options.onError(error)
    targets = []
  }
  options.registry.register(
    createSendMessageTool({
      targets,
      send: (input) => options.client.send(input),
    }),
  )
  return { enabled: true }
}

/**
 * 读取当前会话的未读消息并组装成系统提示词的一段（ADR-0067）。
 * 主进程没有这个接口（旧版本）时返回空；其他错误记日志后这一轮不带消息。
 */
export async function loadInboxPrompt(
  client: Pick<MessageClient, 'inbox'>,
  onError: (error: unknown) => void,
): Promise<{ text?: string; messageIds: string[] }> {
  try {
    const loaded = await client.inbox()
    const text = formatInboxContext(loaded.messages, loaded.hasMore)
    return {
      ...(text === undefined ? {} : { text }),
      messageIds: loaded.messages.map((message) => message.messageId),
    }
  } catch (error) {
    if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
    return { messageIds: [] }
  }
}
