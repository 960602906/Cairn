/** 输入框的发送动作（M11-06 从 Composer.tsx 拆出）。 */
import { openGoal, resolveGoalModeIntent, type SessionView } from '@cairn/core'
import { GOAL_CONDITION_MAX } from '@cairn/protocol'
import { attachmentPart, type PendingAttachment } from './composer-attachments.js'
import { goalErrorNoticeKey } from './composer-commands.js'
import type { SessionActions } from './session-store/types.js'

type SendOptions = Parameters<SessionActions['sendPrompt']>[2]

export interface SendGoalPromptOptions {
  readonly view: SessionView | undefined
  readonly draft: string
  readonly pendingAttachments: readonly PendingAttachment[]
  readonly sessionId: string
  readonly showNotice: (
    key: string,
    tone: 'ok' | 'muted',
    command?: string,
    params?: Readonly<Record<string, string>>,
  ) => void
  readonly referencesOf: (draft: string) => SendOptions
  readonly sendPrompt: SessionActions['sendPrompt']
  readonly setGoal: SessionActions['setGoal']
  readonly send?: 'steer' | 'interrupt' | undefined
}

/** 目标模式发送：已有目标时按普通消息继续；否则解析条件并启动目标。 */
export async function sendGoalPrompt({
  view,
  draft,
  pendingAttachments,
  sessionId,
  showNotice,
  referencesOf,
  sendPrompt,
  setGoal,
  send,
}: SendGoalPromptOptions): Promise<boolean> {
  const current = view === undefined ? undefined : openGoal(view)
  if (current !== undefined) {
    return await sendPrompt(draft, 'normal', {
      ...referencesOf(draft),
      attachments: pendingAttachments,
      send,
    })
  }
  const intent = resolveGoalModeIntent(draft)
  if (intent.kind === 'skip') {
    const sent = await sendPrompt(draft, 'normal', {
      ...referencesOf(draft),
      attachments: pendingAttachments,
      send,
    })
    if (sent) showNotice('composer.goal.skipped', 'muted', 'goal')
    return sent
  }
  if (intent.condition.length > GOAL_CONDITION_MAX) {
    showNotice('composer.command.goal.tooLong', 'muted', 'goal', {
      max: String(GOAL_CONDITION_MAX),
    })
    return false
  }
  // 只有带附件时才构造 content；纯文本仍走 prompt，保持旧协议载荷不变。
  const content =
    pendingAttachments.length === 0
      ? undefined
      : [{ type: 'text' as const, text: draft.trim() }, ...pendingAttachments.map(attachmentPart)]
  const outcome =
    content === undefined
      ? await setGoal(sessionId, intent.condition, draft)
      : await setGoal(sessionId, intent.condition, draft, content)
  if (outcome.ok) {
    showNotice('composer.command.goal.started', 'ok', 'goal')
    return true
  }
  showNotice(goalErrorNoticeKey(outcome.code), 'muted', 'goal')
  return false
}
