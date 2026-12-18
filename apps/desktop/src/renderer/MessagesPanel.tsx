/**
 * 跨会话消息面板（ADR-0067）：收件箱 / 已发送列表、未读标记、回复与发送表单。
 *
 * - 消息列表来自 session-store 的 `messages[sessionId]`，由 `session.message.*` 事件刷新；
 * - 发送失败按错误码就地提示，不写全局错误条；
 * - 目标候选只列同一项目、未归档的其他会话（与主进程校验一致）。
 */
import { Inbox, Mail, Reply, Send } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import type { SessionMessage, SessionMessageKind, SessionSummary } from '@cairn/protocol'
import {
  SessionMessageErrorCode,
  SessionMessageKinds,
  SessionMessageStatuses,
  SessionStatuses,
} from '@cairn/protocol/runtime'
import { useSessionStore } from './store-context.js'
import { Badge, Button, Checkbox, PanelEmpty, SegmentedControl, cn } from './ui/index.js'

type ListTab = 'inbox' | 'sent'

const EMPTY_SESSIONS: readonly SessionSummary[] = []

/** 把发送错误码映射到提示文案的 key（未知错误用通用失败提示）。 */
export function messageErrorKey(code: string): string {
  switch (code) {
    case SessionMessageErrorCode.TargetNotFound:
      return 'messages.error.targetNotFound'
    case SessionMessageErrorCode.CrossProject:
      return 'messages.error.crossProject'
    case SessionMessageErrorCode.SelfSend:
      return 'messages.error.selfSend'
    default:
      return 'messages.error.failed'
  }
}

function formatWhen(ts: number, locale: string): string {
  return new Date(ts).toLocaleString(locale, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function MessagesPanel({
  sessionId,
  view,
  active = true,
}: {
  readonly sessionId: string
  readonly view: SessionView | undefined
  readonly active?: boolean | undefined
}) {
  const { t, i18n } = useTranslation('session')
  const pair = useSessionStore((state) => state.messages?.[sessionId])
  const sessions = useSessionStore((state) => state.sessions ?? EMPTY_SESSIONS)
  const listMessages = useSessionStore((state) => state.listMessages)
  const sendMessage = useSessionStore((state) => state.sendMessage)
  const markMessageRead = useSessionStore((state) => state.markMessageRead)
  const setAutoHandleInbox = useSessionStore((state) => state.setAutoHandleInbox)
  const projectPath = view?.info?.projectPath

  const [tab, setTab] = useState<ListTab>('inbox')
  const [failed, setFailed] = useState(false)
  const [busyId, setBusyId] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const [composeOpen, setComposeOpen] = useState(false)
  const [targetId, setTargetId] = useState('')
  const [kind, setKind] = useState<SessionMessageKind>(SessionMessageKinds.REQUEST)
  const [title, setTitle] = useState('')
  const [content, setContent] = useState('')
  const [replyTo, setReplyTo] = useState<SessionMessage>()
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string>()
  const [sentNotice, setSentNotice] = useState(false)
  const [autoHandleBusy, setAutoHandleBusy] = useState(false)

  const load = useCallback(async () => {
    if (!listMessages) return
    const result = await listMessages(sessionId)
    setFailed(result === undefined)
  }, [listMessages, sessionId])

  useEffect(() => {
    if (!active) return
    void load()
  }, [active, load])

  useEffect(() => {
    setTab('inbox')
    setComposeOpen(false)
    setReplyTo(undefined)
    setSendError(undefined)
    setSentNotice(false)
    setActionError(undefined)
  }, [sessionId])

  const targets = useMemo(
    () =>
      sessions.filter(
        (session) =>
          session.sessionId !== sessionId &&
          session.status !== SessionStatuses.ARCHIVED &&
          (projectPath === undefined || session.projectPath === projectPath),
      ),
    [projectPath, sessionId, sessions],
  )
  const titleOf = useCallback(
    (id: string | undefined) =>
      id === undefined
        ? t('messages.systemSender')
        : sessions.find((session) => session.sessionId === id)?.title.trim() || id,
    [sessions, t],
  )
  const unread =
    pair?.inbox.filter((message) => message.status === SessionMessageStatuses.UNREAD).length ?? 0
  const items = pair === undefined ? undefined : tab === 'inbox' ? pair.inbox : pair.sent
  const autoHandle =
    sessions.find((session) => session.sessionId === sessionId)?.autoHandleInbox === true

  const toggleAutoHandle = async (enabled: boolean) => {
    if (!setAutoHandleInbox) return
    setAutoHandleBusy(true)
    setActionError(undefined)
    const ok = await setAutoHandleInbox(sessionId, enabled)
    setAutoHandleBusy(false)
    if (!ok) setActionError(t('messages.autoHandleFailed'))
  }

  const startReply = (message: SessionMessage) => {
    if (message.fromSessionId === undefined) return
    setReplyTo(message)
    setTargetId(message.fromSessionId)
    setComposeOpen(true)
    setSendError(undefined)
    setSentNotice(false)
  }

  const markRead = async (message: SessionMessage) => {
    if (!markMessageRead) return
    setBusyId(message.messageId)
    setActionError(undefined)
    const ok = await markMessageRead(sessionId, message.messageId)
    setBusyId(undefined)
    if (!ok) setActionError(t('messages.markReadFailed'))
  }

  const submit = async () => {
    if (!sendMessage || sending || targetId === '' || content.trim() === '') return
    setSending(true)
    setSendError(undefined)
    setSentNotice(false)
    const result = await sendMessage({
      fromSessionId: sessionId,
      toSessionId: targetId,
      kind,
      ...(title.trim() === '' ? {} : { title: title.trim() }),
      content: content.trim(),
      ...(replyTo === undefined ? {} : { replyToMessageId: replyTo.messageId }),
    })
    setSending(false)
    if (result.ok) {
      setTitle('')
      setContent('')
      setReplyTo(undefined)
      setSentNotice(true)
    } else {
      setSendError(t(messageErrorKey(result.error.code)))
    }
  }

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex shrink-0 items-center gap-2 border-b-hairline border-hair px-3 py-2">
        <SegmentedControl<ListTab>
          label={t('messages.tabs')}
          value={tab}
          onChange={(next) => {
            setTab(next)
            setActionError(undefined)
          }}
          options={[
            {
              value: 'inbox',
              label: (
                <span className="inline-flex items-center gap-1">
                  {t('messages.inbox')}
                  {unread > 0 && (
                    <span
                      data-unread-count={unread}
                      className="rounded-full bg-accent-soft px-1.5 font-mono text-micro font-medium text-accent tabular-nums"
                    >
                      {unread}
                    </span>
                  )}
                </span>
              ),
            },
            { value: 'sent', label: t('messages.sentTab') },
          ]}
        />
        <Button
          size="sm"
          variant={composeOpen ? 'secondary' : 'primary'}
          className="ml-auto"
          aria-expanded={composeOpen}
          onClick={() => {
            setComposeOpen((open) => !open)
            setSendError(undefined)
            setSentNotice(false)
          }}
        >
          <Send aria-hidden />
          {t('messages.compose')}
        </Button>
      </header>

      <label
        className="flex shrink-0 items-center gap-2 border-b-hairline border-hair px-3 py-1.5 text-note text-fg2"
        title={t('messages.autoHandleHint')}
      >
        <Checkbox
          checked={autoHandle}
          disabled={setAutoHandleInbox === undefined || autoHandleBusy}
          onChange={(event) => void toggleAutoHandle(event.target.checked)}
        />
        <span>{t('messages.autoHandle')}</span>
        {autoHandleBusy && (
          <span className="text-micro text-faint">{t('messages.autoHandleSaving')}</span>
        )}
      </label>

      {composeOpen && (
        <form
          aria-label={t('messages.composeTitle')}
          className="flex shrink-0 flex-col gap-2 border-b-hairline border-hair px-3 py-2.5"
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          {replyTo !== undefined && (
            <div className="flex items-center gap-1.5 rounded-item bg-sunk px-2 py-1 text-note text-fg2">
              <Reply aria-hidden className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {t('messages.replyingTo', { who: titleOf(replyTo.fromSessionId) })}
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setReplyTo(undefined)
                }}
              >
                {t('messages.cancelReply')}
              </Button>
            </div>
          )}
          <div className="flex items-center gap-2">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-micro text-muted">{t('messages.target')}</span>
              <select
                aria-label={t('messages.target')}
                className="h-7 w-full rounded-item border-hairline border-hair bg-paper px-2 text-note text-fg outline-none focus-visible:ring-1 focus-visible:ring-accent"
                value={targetId}
                onChange={(event) => {
                  setTargetId(event.target.value)
                  setSendError(undefined)
                }}
              >
                <option value="">{t('messages.targetPlaceholder')}</option>
                {targets.map((session) => (
                  <option key={session.sessionId} value={session.sessionId}>
                    {session.title.trim() || session.sessionId}
                  </option>
                ))}
              </select>
            </label>
            <div>
              <span className="mb-1 block text-micro text-muted">{t('messages.kind')}</span>
              <SegmentedControl<SessionMessageKind>
                label={t('messages.kind')}
                value={kind}
                onChange={setKind}
                options={[
                  { value: SessionMessageKinds.REQUEST, label: t('messages.kind.request') },
                  { value: SessionMessageKinds.NOTE, label: t('messages.kind.note') },
                ]}
              />
            </div>
          </div>
          {targets.length === 0 && (
            <p className="text-micro text-faint">{t('messages.noTargets')}</p>
          )}
          <input
            aria-label={t('messages.title')}
            className="h-7 w-full rounded-item border-hairline border-hair bg-paper px-2 text-note text-fg outline-none placeholder:text-faint focus-visible:ring-1 focus-visible:ring-accent"
            maxLength={200}
            placeholder={t('messages.titlePlaceholder')}
            value={title}
            onChange={(event) => setTitle(event.target.value)}
          />
          <textarea
            aria-label={t('messages.content')}
            className="min-h-[64px] w-full resize-y rounded-item border-hairline border-hair bg-paper px-2 py-1.5 text-note text-fg outline-none placeholder:text-faint focus-visible:ring-1 focus-visible:ring-accent"
            maxLength={4_000}
            placeholder={t('messages.contentPlaceholder')}
            value={content}
            onChange={(event) => setContent(event.target.value)}
          />
          {sendError !== undefined && (
            <p role="alert" className="rounded-item bg-danger-soft px-2 py-1 text-note text-danger">
              {sendError}
            </p>
          )}
          <div className="flex items-center gap-2">
            <Button
              type="submit"
              size="sm"
              variant="primary"
              disabled={sending || targetId === '' || content.trim() === ''}
            >
              {sending ? t('messages.sending') : t('messages.send')}
            </Button>
            {sentNotice && <span className={cn('text-note text-ok')}>{t('messages.sent')}</span>}
          </div>
        </form>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        {actionError !== undefined && (
          <p
            role="alert"
            className="mx-3 mt-2 rounded-item bg-danger-soft px-2 py-1 text-note text-danger"
          >
            {actionError}
          </p>
        )}
        {failed ? (
          <PanelEmpty icon={<Inbox />} hint={t('messages.failed')}>
            <Button size="sm" variant="secondary" onClick={() => void load()}>
              {t('messages.retry')}
            </Button>
          </PanelEmpty>
        ) : items === undefined ? (
          <p className="px-4 py-6 text-note text-muted">{t('messages.loading')}</p>
        ) : items.length === 0 ? (
          <PanelEmpty
            icon={<Mail />}
            hint={tab === 'inbox' ? t('messages.emptyHint') : t('messages.emptySentHint')}
          >
            {tab === 'inbox' ? t('messages.empty') : t('messages.emptySent')}
          </PanelEmpty>
        ) : (
          <ul
            aria-label={tab === 'inbox' ? t('messages.inboxList') : t('messages.sentList')}
            className="px-2 py-1"
          >
            {items.map((message) => (
              <li
                key={message.messageId}
                className="rounded-item px-2 py-2 transition-colors hover:bg-hover"
              >
                <div className="flex items-center gap-1.5">
                  {tab === 'inbox' && message.status === SessionMessageStatuses.UNREAD && (
                    <span
                      aria-hidden
                      data-unread-dot={message.messageId}
                      className="size-1.5 shrink-0 rounded-full bg-accent"
                    />
                  )}
                  <span className="truncate text-ui font-medium text-fg">
                    {message.title?.trim() || t('messages.untitled')}
                  </span>
                  <Badge tone={message.kind === SessionMessageKinds.REQUEST ? 'accent' : 'neutral'}>
                    {t(`messages.kind.${message.kind}`)}
                  </Badge>
                  <time className="ml-auto shrink-0 text-micro text-faint">
                    {formatWhen(message.createdAt, i18n.language)}
                  </time>
                </div>
                <p className="mt-1 line-clamp-4 text-note whitespace-pre-wrap text-fg2">
                  {message.content}
                </p>
                <div className="mt-1.5 flex items-center gap-1 text-micro text-muted">
                  <span className="min-w-0 flex-1 truncate">
                    {tab === 'inbox'
                      ? t('messages.from', { who: titleOf(message.fromSessionId) })
                      : t('messages.to', { who: titleOf(message.toSessionId) })}
                  </span>
                  {tab === 'inbox' && message.status === SessionMessageStatuses.UNREAD && (
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busyId === message.messageId}
                      onClick={() => void markRead(message)}
                    >
                      {t('messages.markRead')}
                    </Button>
                  )}
                  {tab === 'inbox' && message.fromSessionId !== undefined && (
                    <Button size="sm" variant="ghost" onClick={() => startReply(message)}>
                      <Reply aria-hidden />
                      {t('messages.reply')}
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}
