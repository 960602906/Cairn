/** 用户消息气泡、引用/附件展示、编辑重发与重新生成回退弹窗。 */
import {
  Bot,
  Check,
  Copy,
  FileText,
  MessageSquare,
  Pencil,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from 'lucide-react'
import { memo, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView, UserMessageView } from '@cairn/core'
import type {
  ContentPart,
  MentionLines,
  PromptAgent,
  PromptSession,
  PromptSkill,
  ResolvedMention,
} from '@cairn/protocol'
import { useCanRestore } from '../Checkpoints.js'
import { CollapsibleText } from '../collapsible-text.js'
import {
  attachmentPreview,
  formatAttachmentSize,
  type DraftAttachment,
} from '../composer-attachments.js'
import { COMPOSER_COMMANDS } from '../composer-commands.js'
import { sessionMentionCandidates } from '../composer-shared.js'
import { extractAgents, extractSessions, parseMention, tokenize } from '../composer-tokens.js'
import { FileTypeIcon } from '../file-icons.js'
import { linkClass } from '../link-styles.js'
import { breakLongUnbrokenClass, preWrapBreakClass } from '../text-wrap.js'
import { lastSegment } from '../paths.js'
import { useSessionStore } from '../store-context.js'
import { Button, ConfirmDialog, IconButton, cn } from '../ui/index.js'
import { useCopyFeedback } from '../use-copy.js'
import { textOf } from './model.js'

const COMMAND_NAMES = COMPOSER_COMMANDS.map((command) => command.name)

/** 用户消息里的 `@` 引用 chip：文件与 Agent 共用一套外观（规范 §6）。 */
const mentionChipClass =
  `inline-flex max-w-full min-w-0 items-center gap-1 rounded-xs bg-accent-soft px-1 text-accent align-baseline ${breakLongUnbrokenClass}`

/** 用户区卡片面：气泡、编辑框与删除确认同一档圆角/内距/阴影。 */
const userCardClass = 'rounded-card bg-sunk2 px-3.5 py-2.5 shadow-1'

/**
 * 折叠判断用的文本：正文之外，每个文件附件与图片各占一行，
 * 避免“文字很短但附件很多”的气泡漏判。
 */
function collapseText(parts: readonly ContentPart[]): string {
  return parts
    .map((part) =>
      part.type === 'text' ? part.text : part.type === 'file' ? part.name : '[image]',
    )
    .join('\n')
}

const mentionKey = (path: string, lines?: MentionLines) =>
  `${path}:${lines === undefined ? '' : `${lines.start}-${lines.end}`}`

/** 用户消息里确认存在的 `@` 文件引用：点击在右侧打开。 */
function FileMention({
  text,
  path,
  line,
  onOpenFile,
}: {
  readonly text: string
  readonly path: string
  readonly line: number | undefined
  readonly onOpenFile: ((path: string, line?: number) => void) | undefined
}) {
  const content = (
    <>
      <FileTypeIcon name={lastSegment(path)} />
      {text}
    </>
  )
  const className = mentionChipClass
  return onOpenFile === undefined ? (
    <span data-token="mention" className={className}>
      {content}
    </span>
  ) : (
    <button
      type="button"
      data-token="mention"
      title={path}
      onClick={() => onOpenFile(path, line)}
      className={`${className} cursor-pointer outline-none hover:bg-press focus-visible:ring-1 focus-visible:ring-accent`}
    >
      {content}
    </button>
  )
}

/** 用户消息里的图片（ADR-0052）：按 blob 引用读取内容；读不到时退回文字占位。 */
const MessageImage = memo(function MessageImage({
  part,
}: {
  readonly part: Extract<ContentPart, { type: 'image' }>
}) {
  const { t } = useTranslation('session')
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    let alive = true
    void attachmentPreview(part.blobRef, part.mimeType).then((value) => {
      if (alive) setSrc(value)
    })
    return () => {
      alive = false
    }
  }, [part.blobRef, part.mimeType])
  if (src === undefined) return <span className="text-faint">{t('message.image')}</span>
  return (
    <img
      src={src}
      alt={t('message.image')}
      className="mt-1 max-h-64 max-w-full rounded-item border-hairline border-hair"
    />
  )
})

/** 用户消息里的文件附件：显示名称与大小；正文已经作为上下文发给模型。 */
const MessageFile = memo(function MessageFile({
  part,
}: {
  readonly part: Extract<ContentPart, { type: 'file' }>
}) {
  return (
    <span className="mr-1 inline-flex max-w-full items-center gap-1.5 rounded-sm border-hairline border-hair bg-raise px-2 py-1 align-baseline text-note text-fg2">
      <FileText aria-hidden className="size-3.5 shrink-0 text-muted" />
      <span className="min-w-0 truncate">{part.name}</span>
      <span className="shrink-0 text-faint">{formatAttachmentSize(part.size)}</span>
    </span>
  )
})

/**
 * 用户消息：原样显示（不按 Markdown 解释），保留换行。指令、确认过的 `@` 引用与网址
 * 用和输入框一致的分词高亮；引用和网址可以点。
 */
const UserContent = memo(function UserContent({
  parts,
  mentions,
  skills,
  agents,
  sessions,
  onOpenFile,
}: {
  readonly parts: readonly ContentPart[]
  readonly mentions: readonly ResolvedMention[]
  readonly skills: readonly PromptSkill[]
  readonly agents: readonly PromptAgent[]
  readonly sessions: readonly PromptSession[]
  readonly onOpenFile: ((path: string, line?: number) => void) | undefined
}) {
  const resolved = useMemo(
    () => new Set(mentions.map((mention) => mentionKey(mention.path, mention.lines))),
    [mentions],
  )
  const agentNames = useMemo(() => new Set(agents.map((agent) => agent.name)), [agents])
  const sessionNames = useMemo(
    () =>
      new Set(
        sessions.flatMap((session) => [
          session.title,
          session.sessionId,
          `${session.title} (${session.sessionId.slice(0, 8)})`,
        ]),
      ),
    [sessions],
  )
  const renderText = (text: string) =>
    tokenize(text, { commands: COMMAND_NAMES }).map((token) => {
      if (token.type === 'text') return token.text
      if (token.type === 'command') {
        return (
          <span
            key={token.start}
            data-token="command"
            className={`rounded-xs bg-accent-soft px-0.5 font-mono ${breakLongUnbrokenClass}`}
          >
            {token.text}
          </span>
        )
      }
      if (token.type === 'code') {
        return (
          <code
            key={token.start}
            className={`rounded-xs bg-sunk2 px-0.5 font-mono ${breakLongUnbrokenClass}`}
          >
            {token.text}
          </code>
        )
      }
      if (token.type === 'url') {
        return (
          <a
            key={token.start}
            href={token.text}
            target="_blank"
            rel="noreferrer"
            className={linkClass}
          >
            {token.text}
          </a>
        )
      }
      const parsed = parseMention(token.text.slice(1))
      if (parsed === undefined) return token.text
      if (agentNames.has(parsed.path)) {
        return (
          <span key={token.start} data-token="agent" className={mentionChipClass}>
            <Bot aria-hidden className="size-3.5" />
            {token.text}
          </span>
        )
      }
      if (sessionNames.has(parsed.path)) {
        return (
          <span key={token.start} data-token="session" className={mentionChipClass}>
            <MessageSquare aria-hidden className="size-3.5" />
            {token.text}
          </span>
        )
      }
      if (!resolved.has(mentionKey(parsed.path, parsed.lines))) return token.text
      return (
        <FileMention
          key={token.start}
          text={token.text}
          path={parsed.path}
          line={parsed.lines?.start}
          onOpenFile={onOpenFile}
        />
      )
    })

  return parts.map((part, index) => (
    <p key={index} className={preWrapBreakClass}>
      {part.type === 'text' ? (
        <>
          {index === 0 &&
            skills.map((skill) => (
              <span
                key={skill.name}
                data-token="skill"
                className="mr-1 inline-flex items-center rounded-xs bg-accent-soft px-1 font-mono text-note text-accent"
              >
                /{skill.name}
              </span>
            ))}
          {renderText(part.text)}
        </>
      ) : part.type === 'image' ? (
        <MessageImage part={part} />
      ) : (
        <MessageFile part={part} />
      )}
    </p>
  ))
})

/** 回退对话的确认框（编辑重发 / 重新生成共用）。 */
function RewindDialog({
  open,
  later,
  onClose,
  onConfirm,
}: {
  readonly open: boolean
  readonly later: number
  readonly onClose: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => !next && onClose()}
      tone="danger"
      icon={<TriangleAlert />}
      title={t('rewind.title')}
      description={
        later > 0 ? t('rewind.description', { count: later }) : t('rewind.descriptionLast')
      }
      cancelLabel={tc('action.cancel')}
      confirmLabel={t('rewind.confirm')}
      onConfirm={onConfirm}
    />
  )
}

/** 轮次操作里的“重新生成”：回退这一轮并按原输入重新开始。 */
export function RegenerateButton({
  view,
  messageId,
  turnNumber,
  turnCount,
}: {
  readonly view: SessionView
  readonly messageId: string
  readonly turnNumber: number | undefined
  readonly turnCount: number
}) {
  const { t } = useTranslation('session')
  const canRewind = useCanRestore(view)
  const regenerate = useSessionStore((s) => s.regenerate)
  const [confirming, setConfirming] = useState(false)
  const later = turnCount - (turnNumber ?? turnCount)
  const run = () => void regenerate(messageId)
  return (
    <>
      <IconButton
        label={t('message.regenerate')}
        size="icon-sm"
        disabled={!canRewind}
        onClick={() => (later > 0 ? setConfirming(true) : run())}
      >
        <RefreshCw />
      </IconButton>
      <RewindDialog
        open={confirming}
        later={later}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          run()
        }}
      />
    </>
  )
}

/** 用户气泡下：编辑、复制、删除本轮；删除用内联确认条，不用模态框。 */
function UserMessageActions({
  text,
  canAct,
  onEdit,
  onDelete,
}: {
  readonly text: string
  readonly canAct: boolean
  readonly onEdit: () => void
  readonly onDelete: () => Promise<void>
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation()
  const { copied, copy } = useCopyFeedback()
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const confirmDelete = async () => {
    if (deleting) return
    setDeleting(true)
    try {
      await onDelete()
    } finally {
      // onDelete 抛错时也要恢复按钮，别让确认条永远停在禁用状态。
      setDeleting(false)
      setConfirmingDelete(false)
    }
  }

  if (confirmingDelete) {
    return (
      <div data-testid="user-message-delete-confirm" className={`mt-1 w-full ${userCardClass}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-ui text-fg">{t('message.deleteTurn.title')}</span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={deleting}
              onClick={() => setConfirmingDelete(false)}
            >
              {tc('action.cancel')}
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={deleting}
              onClick={() => void confirmDelete()}
            >
              {t('message.deleteTurn.confirm')}
            </Button>
          </div>
        </div>
        <p className="mt-1.5 text-note leading-relaxed text-muted">
          {t('message.deleteTurn.description')}
        </p>
      </div>
    )
  }

  return (
    <div
      data-testid="user-message-actions"
      className={cn(
        'mt-1 flex items-center justify-end gap-0.5 opacity-0 pointer-events-none transition-opacity',
        'group-hover/user-turn:opacity-100 group-hover/user-turn:pointer-events-auto',
        'group-focus-within/user-turn:opacity-100 group-focus-within/user-turn:pointer-events-auto',
      )}
    >
      <IconButton label={t('message.edit')} size="icon-sm" disabled={!canAct} onClick={onEdit}>
        <Pencil />
      </IconButton>
      <IconButton
        label={copied ? t('message.copied') : t('message.copyUser')}
        size="icon-sm"
        disabled={!canAct || text === ''}
        onClick={() => void copy(text)}
      >
        {copied ? <Check className="text-ok" /> : <Copy />}
      </IconButton>
      <IconButton
        label={t('message.deleteTurn')}
        size="icon-sm"
        disabled={!canAct}
        className={cn('hover:bg-danger-soft hover:text-danger')}
        onClick={() => setConfirmingDelete(true)}
      >
        <Trash2 />
      </IconButton>
    </div>
  )
}

/** 用户消息：气泡，以及“编辑并重发”。 */
export function UserMessage({
  message,
  view,
  canEdit,
  turnNumber,
  turnCount,
  onOpenFile,
}: {
  readonly message: UserMessageView
  readonly view: SessionView
  readonly canEdit: boolean
  readonly turnNumber: number | undefined
  readonly turnCount: number
  readonly onOpenFile?: ((path: string, line?: number) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const canRewind = useCanRestore(view)
  const editMessage = useSessionStore((s) => s.editMessage)
  const deleteTurn = useSessionStore((s) => s.deleteTurn)
  const agents = useSessionStore((s) => s.agents) ?? []
  const sessionList = useSessionStore((s) => s.sessions) ?? []
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const later = turnCount - (turnNumber ?? turnCount)

  const startEditing = () => {
    setDraft(textOf(message.content))
    setEditing(true)
  }
  const cancelEditing = () => {
    setEditing(false)
    setConfirming(false)
  }
  const save = async () => {
    if (draft.trim() === '' || saving) return
    setSaving(true)
    const agentMentions = agents.flatMap((agent) =>
      [agent.name['zh-CN'], agent.name['en-US']]
        .map((name) => name?.trim())
        .filter((name): name is string => name !== undefined && name !== '')
        .map((name) => ({ agentId: agent.agentId, name })),
    )
    const attachments: DraftAttachment[] = message.content.flatMap((part): DraftAttachment[] => {
      if (part.type === 'image') {
        return [
          {
            blobRef: part.blobRef,
            kind: 'image' as const,
            name: `image.${part.mimeType.split('/')[1] ?? 'png'}`,
            mimeType: part.mimeType,
            size: 0,
          },
        ]
      }
      return part.type === 'file'
        ? [
            {
              blobRef: part.blobRef,
              kind: 'file' as const,
              name: part.name,
              mimeType: part.mimeType,
              size: part.size,
            },
          ]
        : []
    })
    const sessionMentions = sessionMentionCandidates(
      sessionList,
      view.sessionId,
      view.info?.projectPath,
      message.sessions ?? [],
    )
    const sent = await editMessage(message.messageId, draft, {
      agents: extractAgents(draft, agentMentions),
      agentNames: agentMentions.map((item) => item.name),
      ...(sessionMentions.length > 0
        ? {
            sessions: extractSessions(draft, sessionMentions),
            sessionNames: sessionMentions.flatMap((item) => [item.name, item.sessionId]),
          }
        : {}),
      attachments,
    })
    setSaving(false)
    if (sent) setEditing(false)
  }
  const requestSave = () => {
    if (later > 0) setConfirming(true)
    else void save()
  }

  return (
    <>
      {editing ? (
        <div className={`w-full max-w-[78%] ${userCardClass}`}>
          <textarea
            aria-label={t('message.edit')}
            autoFocus
            value={draft}
            rows={Math.min(8, Math.max(2, draft.split('\n').length))}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault()
                cancelEditing()
              } else if (
                event.key === 'Enter' &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault()
                requestSave()
              }
            }}
            className="block max-h-[45vh] w-full resize-y break-words bg-transparent text-body text-fg caret-fg outline-none placeholder:text-faint"
          />
          <div className="mt-2 flex items-center justify-end gap-1.5">
            <Button size="sm" variant="ghost" disabled={saving} onClick={cancelEditing}>
              {t('message.edit.cancel')}
            </Button>
            <Button size="sm" disabled={saving || draft.trim() === ''} onClick={requestSave}>
              {t('message.edit.save')}
            </Button>
          </div>
        </div>
      ) : (
        <div
          data-testid="user-turn-hover"
          className="group/user-turn flex w-fit min-w-0 max-w-[78%] flex-col items-stretch"
        >
          <div data-message-id={message.messageId} className={`${userCardClass} min-w-0 text-fg`}>
            <CollapsibleText text={collapseText(message.content)}>
              <UserContent
                parts={message.content}
                mentions={message.mentions ?? []}
                skills={message.skills ?? []}
                agents={message.agents ?? []}
                sessions={message.sessions ?? []}
                onOpenFile={onOpenFile}
              />
            </CollapsibleText>
          </div>
          {canEdit && (
            <UserMessageActions
              text={textOf(message.content)}
              canAct={canRewind}
              onEdit={startEditing}
              onDelete={async () => {
                await deleteTurn(message.messageId)
              }}
            />
          )}
        </div>
      )}
      <RewindDialog
        open={confirming}
        later={later}
        onClose={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false)
          void save()
        }}
      />
    </>
  )
}
