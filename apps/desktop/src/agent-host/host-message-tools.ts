/**
 * 宿主侧的跨会话消息（ADR-0067）：`send_message` 工具与收件箱读取。
 *
 * 从这里拆出，避免 `host.ts` 继续膨胀；运行时只注入端点与工具注册表。
 * 主进程负责同项目寻址校验、落库与事件；宿主把拒绝原因转成工具错误交给模型。
 */
import {
  createReadMessageTool,
  createSendMessageTool,
  ToolError,
  ToolErrorCode,
  type FullInboxMessage,
  type MessageTarget,
  type SendMessageInput,
  type ToolRegistry,
} from '@cairn/core'
import {
  RpcError,
  RpcErrorCode,
  SessionMessageErrorCode,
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
  get(messageId: string): Promise<FullInboxMessage>
}

/** 把主进程的拒绝原因转成模型能读懂的短语。 */
function messageReason(error: RpcError): string {
  switch (error.code) {
    case SessionMessageErrorCode.TargetNotFound:
      return 'the target session does not exist or is archived'
    case SessionMessageErrorCode.CrossProject:
      return 'the target session belongs to another project'
    case SessionMessageErrorCode.SelfSend:
      return 'you cannot send a message to your own session'
    case SessionMessageErrorCode.NotFound:
      return 'the message does not exist or is not addressed to this session'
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
    async get(messageId) {
      try {
        return await endpoint.request('host.messages.get', { messageId })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        throw new ToolError(
          ToolErrorCode.ExecutionFailed,
          `Could not read the message: ${messageReason(error)}.`,
          { code: error.code },
        )
      }
    },
  }
}

export interface MessageToolRegistration {
  readonly registry: ToolRegistry
  readonly client: MessageClient
  readonly onError: (error: unknown) => void
}

export interface RegisteredMessageTools {
  readonly enabled: boolean
  /** 重新读取可发送的会话列表；下一轮准备工具说明前调用。 */
  refreshTargets(): Promise<void>
}

/**
 * 登记 `send_message` 与 `read_message` 工具。主进程没有消息接口（旧版本）时不登记；
 * 目标会话列表按轮刷新，列在工具说明里。
 */
export async function registerMessageTools(
  options: MessageToolRegistration,
): Promise<RegisteredMessageTools> {
  let targets: readonly MessageTarget[]
  try {
    targets = (await options.client.targets()).targets
  } catch (error) {
    if (error instanceof RpcError && error.code === RpcErrorCode.MethodNotFound)
      return { enabled: false, refreshTargets: async () => undefined }
    options.onError(error)
    targets = []
  }
  options.registry.register(
    createSendMessageTool({
      get targets() {
        return targets
      },
      send: (input) => options.client.send(input),
    }),
  )
  options.registry.register(
    createReadMessageTool({
      read: (messageId) => options.client.get(messageId),
    }),
  )
  return {
    enabled: true,
    async refreshTargets() {
      try {
        targets = (await options.client.targets()).targets
      } catch (error) {
        options.onError(error)
      }
    },
  }
}

export function registerMessageEndpointTools(
  registry: ToolRegistry,
  endpoint: Pick<HostEndpoint, 'request'>,
  onError: (error: unknown) => void,
): Promise<RegisteredMessageTools> {
  return registerMessageTools({ registry, client: createMessageClient(endpoint), onError })
}
