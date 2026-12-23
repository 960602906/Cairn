/**
 * 消息通道生产接线：事件总线 → `ChannelService`、远程审批令牌与 Telegram 长轮询（M16-02 / M16-03）。
 */
import {
  EventTypes,
  type ChannelConfig,
  type ChannelEventType,
  type ChannelNotificationPayload,
  type ChannelType,
  type EventEnvelope,
} from '@cairn/protocol'
import type { ScheduledTaskRecord, ScheduledTaskRunRecord, Storage } from '@cairn/storage'
import type { SessionEventService } from './services/event-service.js'
import type { ChannelService } from './services/channel-service.js'
import type { ApprovalService } from './services/approval-service.js'
import type { RemoteApprovalBroker } from './services/remote-approval-broker.js'
import { processTelegramUpdates, type TelegramUpdate } from './services/telegram-channel.js'
import { createChannelService } from './services/channel-service.js'
import { createRemoteApprovalBroker } from './services/remote-approval-broker.js'
import { sendFeishuNotification } from './services/feishu-channel.js'
import { sendSlackNotification } from './services/slack-channel.js'
import { sendTelegramNotification } from './services/telegram-channel.js'
import type { CredentialProvider } from '@cairn/core'

const BIDIRECTIONAL_TYPES = new Set<ChannelType>(['telegram', 'slack', 'feishu'])

export function channelSecretRef(channelId: string): string {
  return `channel-${channelId}`
}

export function isBidirectionalChannel(channel: ChannelConfig): boolean {
  return BIDIRECTIONAL_TYPES.has(channel.type)
}

/** 仅处理 Telegram 私聊回调，拒绝群聊/频道误触。 */
export function isTelegramPrivateChatUpdate(update: TelegramUpdate): boolean {
  const chat = update.callback_query?.message?.chat
  if (!chat?.type) return true
  return chat.type === 'private'
}

export function filterTelegramPrivateUpdates(updates: readonly TelegramUpdate[]): TelegramUpdate[] {
  return updates.filter(isTelegramPrivateChatUpdate)
}

/** 从整批 updates（含已拒绝的群聊）计算 Telegram `offset`，避免卡在旧 `update_id`。 */
export function telegramPollingOffset(updates: readonly TelegramUpdate[]): number | undefined {
  if (updates.length === 0) return undefined
  return Math.max(...updates.map((u) => u.update_id)) + 1
}

export function createChannelRuntime(options: {
  readonly storage: Pick<Storage, 'notificationChannels'>
  readonly credentials: CredentialProvider
  readonly approvals: Pick<ApprovalService, 'resolve'>
  readonly sessions: {
    abort(params: { sessionId: string }): unknown
    pauseGoal(params: { sessionId: string }): unknown
  }
  readonly isSafeMode: () => boolean
}): { readonly channels: ChannelService; readonly remoteBroker: RemoteApprovalBroker } {
  const channels = createChannelService({
    storage: options.storage,
    credentials: options.credentials,
    isSafeMode: options.isSafeMode,
    adapters: {
      telegram: ({ channel, secret, payload }) =>
        sendTelegramNotification({ channel, botToken: secret, payload }),
      slack: ({ channel, secret, payload }) =>
        sendSlackNotification({ channel, botToken: secret, payload }),
      feishu: ({ channel, secret, payload }) =>
        sendFeishuNotification({ channel, accessToken: secret, payload }),
    },
  })
  const remoteBroker = createRemoteApprovalBroker({
    storage: options.storage,
    approvals: options.approvals,
    isSafeMode: options.isSafeMode,
    onAbortRun: (sessionId) => {
      void options.sessions.abort({ sessionId })
    },
    onPauseGoal: (sessionId) => {
      void options.sessions.pauseGoal({ sessionId })
    },
  })
  return { channels, remoteBroker }
}

function sessionMeta(
  storage: Pick<Storage, 'sessions' | 'projects'>,
  sessionId: string,
): Pick<ChannelNotificationPayload, 'projectId' | 'projectName' | 'sessionTitle'> {
  const session = storage.sessions.get(sessionId)
  const projectId = session?.projectId
  const project = projectId === undefined ? undefined : storage.projects.get(projectId)
  return {
    ...(projectId === undefined ? {} : { projectId }),
    ...(project?.name ? { projectName: project.name } : {}),
    ...(session?.title ? { sessionTitle: session.title } : {}),
  }
}

function toolTargetSummary(targets: {
  readonly paths?: readonly string[] | undefined
  readonly command?: string | undefined
}): string | undefined {
  if (targets.command) return targets.command
  if (targets.paths && targets.paths.length > 0) return targets.paths.join(', ')
  return undefined
}

function channelsForEvent(
  storage: Pick<Storage, 'notificationChannels'>,
  eventType: ChannelEventType,
  projectId?: string,
): ChannelConfig[] {
  return storage.notificationChannels.list().filter((ch) => {
    if (!ch.enabled || !ch.events.includes(eventType)) return false
    if (ch.projectIds && ch.projectIds.length > 0 && projectId) {
      return ch.projectIds.includes(projectId)
    }
    return true
  })
}

/** 从同批事件或更早缓存的 `tool.requested` 解析工具名（审批事件本身不含名称）。 */
export function resolveApprovalToolName(
  toolCallId: string,
  batch: readonly EventEnvelope[],
  toolNamesByCallId?: ReadonlyMap<string, string>,
): string | undefined {
  const pendingTool = batch.find(
    (item) => item.type === EventTypes.TOOL_REQUESTED && item.payload.toolCallId === toolCallId,
  )
  if (pendingTool?.type === EventTypes.TOOL_REQUESTED) return pendingTool.payload.name
  return toolNamesByCallId?.get(toolCallId)
}

/** 将会话事件映射为通道通知（供单测与运行时共用）。 */
export function mapSessionEventToChannelAction(
  event: EventEnvelope,
  batch: readonly EventEnvelope[],
  toolNamesByCallId?: ReadonlyMap<string, string>,
): { readonly eventType: ChannelEventType; readonly summary: string } | undefined {
  switch (event.type) {
    case EventTypes.APPROVAL_REQUESTED: {
      const toolCallId = event.payload.toolCallId
      const name = resolveApprovalToolName(toolCallId, batch, toolNamesByCallId) ?? 'tool'
      return {
        eventType: EventTypes.APPROVAL_REQUESTED,
        summary: `Approval required for ${name}`,
      }
    }
    case EventTypes.GOAL_ENDED: {
      if (event.payload.reason === 'met') {
        return { eventType: 'goal.completed', summary: 'Goal completed' }
      }
      if (event.payload.reason === 'impossible') {
        return { eventType: 'goal.failed', summary: 'Goal marked impossible' }
      }
      return undefined
    }
    case EventTypes.TURN_FAILED:
      if (event.parentRunId !== undefined) return undefined
      return {
        eventType: 'run.failed',
        summary: event.payload.error.code,
      }
    case EventTypes.SESSION_CRASHED:
      if (event.parentRunId !== undefined) return undefined
      return {
        eventType: 'run.failed',
        summary: event.payload.error.code,
      }
    default:
      return undefined
  }
}

export function scheduleFinishedChannelPayload(
  run: ScheduledTaskRunRecord,
  task: ScheduledTaskRecord,
): ChannelNotificationPayload {
  const statusLabel =
    run.status === 'completed'
      ? 'completed'
      : run.status === 'failed' || run.status === 'error'
        ? 'failed'
        : run.status
  return {
    eventType: 'schedule.finished',
    summary: `${task.title}: ${statusLabel}`,
    ts: run.finishedAt ?? Date.now(),
    ...(run.sessionId === undefined ? {} : { sessionId: run.sessionId }),
  }
}

export interface StartupChannelWiringOptions {
  readonly storage: Pick<Storage, 'notificationChannels' | 'sessions' | 'projects'>
  readonly events: Pick<SessionEventService, 'subscribe'>
  readonly channels: ChannelService
  readonly remoteBroker: RemoteApprovalBroker
  readonly approvals: Pick<ApprovalService, 'list' | 'subscribe'>
  readonly credentials: Pick<CredentialProvider, 'resolve'>
  readonly isSafeMode: () => boolean
  readonly reportError: (error: unknown) => void
  readonly fetchImpl?: typeof fetch
  readonly sleep?: (ms: number) => Promise<void>
}

export function chainScheduleRunFinished(
  desktop: (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => void,
  extra?: (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => void,
): (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => void {
  return (run, task) => {
    desktop(run, task)
    extra?.(run, task)
  }
}

export function createStartupChannelWiring(options: StartupChannelWiringOptions) {
  let stopped = true
  let unsubscribeEvents: (() => void) | undefined
  let unsubscribeApprovals: (() => void) | undefined
  let pollGeneration = 0
  const telegramOffsets = new Map<string, number>()
  let trackedApprovals = new Set<string>()
  const toolNamesByCallId = new Map<string, string>()

  const rememberToolRequested = (batch: readonly EventEnvelope[]) => {
    for (const item of batch) {
      if (item.type === EventTypes.TOOL_REQUESTED) {
        toolNamesByCallId.set(item.payload.toolCallId, item.payload.name)
      }
    }
  }

  const syncApprovalRevocations = () => {
    const current = new Set(options.approvals.list().map((entry) => entry.request.approvalId))
    for (const approvalId of trackedApprovals) {
      if (!current.has(approvalId)) options.remoteBroker.revokeApproval(approvalId)
    }
    trackedApprovals = current
  }

  const dispatchScheduleFinished = (run: ScheduledTaskRunRecord, task: ScheduledTaskRecord) => {
    void options.channels
      .notify(scheduleFinishedChannelPayload(run, task))
      .catch(options.reportError)
  }

  const dispatchApproval = async (
    sessionId: string,
    event: Extract<EventEnvelope, { type: typeof EventTypes.APPROVAL_REQUESTED }>,
    batch: readonly EventEnvelope[],
  ) => {
    // 审批登记在 `approval.requested` 事件之后完成；微任务让步以便 `approvals.list()` 可见。
    await new Promise<void>((resolve) => {
      queueMicrotask(resolve)
    })
    const mapped = mapSessionEventToChannelAction(event, batch, toolNamesByCallId)
    if (!mapped) return
    const meta = sessionMeta(options.storage, sessionId)
    const pending = options.approvals
      .list()
      .find((entry) => entry.request.approvalId === event.payload.approvalId)
    const toolCallId = event.payload.toolCallId
    const toolName =
      pending?.request.tool.name ?? resolveApprovalToolName(toolCallId, batch, toolNamesByCallId)
    const targetSummary = pending ? toolTargetSummary(pending.request.targets) : undefined
    const summary =
      pending?.request.preview?.summary ??
      (toolName ? `Approval required for ${toolName}` : mapped.summary)
    const base: ChannelNotificationPayload = {
      eventType: EventTypes.APPROVAL_REQUESTED,
      sessionId,
      summary,
      ts: event.ts,
      approvalId: event.payload.approvalId,
      ...(toolName ? { toolName } : {}),
      ...(targetSummary ? { targetSummary } : {}),
      ...meta,
    }
    const targets = channelsForEvent(options.storage, EventTypes.APPROVAL_REQUESTED, meta.projectId)
    await Promise.all(
      targets.map(async (channel) => {
        let payload = base
        if (
          isBidirectionalChannel(channel) &&
          channel.allowedSenderIds &&
          channel.allowedSenderIds.length > 0
        ) {
          const token = options.remoteBroker.issueToken({
            approvalId: event.payload.approvalId,
            sessionId,
            channelId: channel.channelId,
            overridable: pending?.request.overridable,
          })
          if (token) payload = { ...base, actionToken: token }
        }
        try {
          await options.channels.deliver(channel.channelId, payload)
        } catch (error) {
          options.reportError(error)
        }
      }),
    )
  }

  const handleBatch = (sessionId: string, batch: readonly EventEnvelope[]) => {
    rememberToolRequested(batch)
    for (const event of batch) {
      if (event.type === EventTypes.APPROVAL_REQUESTED) {
        void dispatchApproval(
          sessionId,
          event as Extract<EventEnvelope, { type: typeof EventTypes.APPROVAL_REQUESTED }>,
          batch,
        )
        continue
      }
      if (event.type === EventTypes.APPROVAL_RESOLVED) {
        options.remoteBroker.revokeApproval(event.payload.approvalId)
        continue
      }
      const mapped = mapSessionEventToChannelAction(event, batch)
      if (!mapped) continue
      const payload: ChannelNotificationPayload = {
        eventType: mapped.eventType,
        summary: mapped.summary,
        sessionId,
        ts: event.ts,
        ...sessionMeta(options.storage, sessionId),
      }
      void options.channels.notify(payload).catch(options.reportError)
    }
  }

  const enabledTelegramFingerprint = (): string =>
    options.storage.notificationChannels
      .list()
      .filter((ch) => ch.type === 'telegram' && ch.enabled && ch.secretRef)
      .map((ch) => ch.channelId)
      .sort()
      .join(',')

  const shouldPollTelegram = (): boolean =>
    !options.isSafeMode() &&
    !options.remoteBroker.status().paused &&
    enabledTelegramFingerprint().length > 0

  const pollTelegramLoop = async (generation: number) => {
    const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)))
    let fingerprint = ''
    while (!stopped && generation === pollGeneration) {
      if (!shouldPollTelegram()) {
        await sleep(2_000)
        continue
      }
      const fp = enabledTelegramFingerprint()
      if (fp !== fingerprint) {
        fingerprint = fp
        telegramOffsets.clear()
      }
      const channels = options.storage.notificationChannels
        .list()
        .filter((ch) => ch.type === 'telegram' && ch.enabled && ch.secretRef)
      await Promise.all(
        channels.map(async (channel) => {
          if (stopped || generation !== pollGeneration) return
          let secret: string | undefined
          try {
            secret = (await options.credentials.resolve(channel.secretRef!))?.apiKey
          } catch {
            secret = undefined
          }
          if (!secret) return
          const baseUrl = channel.endpointUrl?.replace(/\/$/, '') || 'https://api.telegram.org'
          const offset = telegramOffsets.get(channel.channelId)
          const query = new URLSearchParams({
            timeout: '25',
            ...(offset === undefined ? {} : { offset: String(offset) }),
          })
          const fetchFn = options.fetchImpl ?? fetch
          try {
            const res = await fetchFn(`${baseUrl}/bot${secret}/getUpdates?${query.toString()}`)
            if (!res.ok) return
            const body = (await res.json()) as {
              readonly ok?: boolean
              readonly result?: TelegramUpdate[]
            }
            if (!body.ok || !body.result) {
              await sleep(2_000)
              return
            }
            const allUpdates = body.result
            const pollOffset = telegramPollingOffset(allUpdates)
            if (pollOffset !== undefined) telegramOffsets.set(channel.channelId, pollOffset)
            const updates = filterTelegramPrivateUpdates(allUpdates)
            await processTelegramUpdates({
              channelId: channel.channelId,
              updates,
              broker: options.remoteBroker,
            })
          } catch (error) {
            options.reportError(error)
            await sleep(3_000)
          }
        }),
      )
      if (!stopped && generation === pollGeneration) await sleep(200)
    }
  }

  const restartTelegramPolling = () => {
    pollGeneration += 1
    const generation = pollGeneration
    void pollTelegramLoop(generation)
  }

  return {
    onScheduleRunFinished: dispatchScheduleFinished,
    start() {
      if (!stopped) return
      stopped = false
      trackedApprovals = new Set(options.approvals.list().map((entry) => entry.request.approvalId))
      unsubscribeEvents = options.events.subscribe(handleBatch)
      unsubscribeApprovals = options.approvals.subscribe(() => syncApprovalRevocations())
      restartTelegramPolling()
    },
    stop() {
      stopped = true
      pollGeneration += 1
      unsubscribeEvents?.()
      unsubscribeEvents = undefined
      unsubscribeApprovals?.()
      unsubscribeApprovals = undefined
    },
    /** 通道列表变更后重启 Telegram 轮询（测试与设置页保存后可用）。 */
    bumpTelegramPolling: restartTelegramPolling,
  }
}
