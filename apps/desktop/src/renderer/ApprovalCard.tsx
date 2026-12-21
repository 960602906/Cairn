/**
 * 审批卡片（M2-05，视觉规范 §6；M1-11b 起）：当前会话的未决审批，按请求顺序。
 *
 * 浮起的卡片：标题是一个问题（“要运行这条命令吗？”），下面是命令、改动或路径，以及触发审批的原因；
 * 再下面是三个编号选项：
 * 1. 运行一次（Enter）
 * 2. 运行，并且以后同类操作不再询问（写明作用范围：仅此项目）
 * 3. 不运行，告诉 Agent 换个做法（Esc）：选中后出现说明输入框，Enter 提交（说明交给模型）
 *
 * 键盘：数字键 1–3 直接选择，Enter 选 1，Esc 拒绝。只有最早的一张卡片响应键盘；正在别的输入框里打字、
 * 或有对话框和菜单打开时不响应。没有检查点（`no_checkpoint`）时只能继续一次或拒绝。
 * 决定期间选项不可用；失败时错误由错误横幅显示，卡片保留。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  APPROVAL_FEEDBACK_MAX_LENGTH,
  type ApprovalDecision,
  type PendingApproval,
  type PermissionMode,
  ApprovalDecisions,
} from '@cairn/protocol'
import { describeCron, isScheduleToolName } from '@cairn/core'
import { resolveAgentName } from './agents/model.js'
import { isEditableTarget, isInteractiveTarget } from './layout/shortcuts.js'
import { useSessionStore } from './store-context.js'
import { SandboxBadge } from './SandboxBadge.js'
import { sandboxLabels } from './sandbox-labels.js'
import { cn, Kbd } from './ui/index.js'

const NONE: readonly PendingApproval[] = []

function formatInput(input: unknown): string {
  try {
    return JSON.stringify(input, null, 2) ?? ''
  } catch {
    return String(input)
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null
    ? (value as Record<string, unknown>)
    : undefined
}

/** `delegate` 审批：可读摘要（本地化 Agent 名、任务、目标），避免抖整段 JSON。 */
function DelegateApprovalBody({
  input,
  detailsLabel,
}: {
  readonly input: unknown
  readonly detailsLabel: string
}) {
  const { t, i18n } = useTranslation('session')
  const agents = useSessionStore((state) => state.agents) ?? []
  const record = asRecord(input)
  const agentId = typeof record?.['agent'] === 'string' ? record['agent'] : ''
  const task = typeof record?.['task'] === 'string' ? record['task'] : ''
  const brief = asRecord(record?.['brief'])
  const goal = typeof brief?.['goal'] === 'string' ? brief['goal'] : ''
  const context = typeof brief?.['context'] === 'string' ? brief['context'] : ''
  const deliverable = typeof brief?.['deliverable'] === 'string' ? brief['deliverable'] : ''
  const name = resolveAgentName(
    agents,
    agentId,
    i18n.language,
    agentId === 'builtin.coder' ? t('composer.agent.default') : agentId,
  )
  const preview = [goal, context, deliverable].find((part) => part.trim() !== '')
  return (
    <div className="mb-2 rounded-item bg-sunk px-3 py-2.5" data-testid="delegate-approval-body">
      <dl className="flex flex-col gap-2 text-ui">
        {name !== '' && (
          <div>
            <dt className="text-note text-muted">{t('approval.delegate.agent')}</dt>
            <dd className="mt-0.5 font-medium text-fg" data-testid="delegate-approval-agent">
              {name}
            </dd>
          </div>
        )}
        {task !== '' && (
          <div>
            <dt className="text-note text-muted">{t('approval.delegate.task')}</dt>
            <dd className="mt-0.5 whitespace-pre-wrap break-words text-fg">{task}</dd>
          </div>
        )}
        {preview !== undefined && (
          <div>
            <dt className="text-note text-muted">{t('approval.delegate.brief')}</dt>
            <dd className="mt-0.5 line-clamp-6 whitespace-pre-wrap break-words text-fg2">
              {preview}
            </dd>
          </div>
        )}
      </dl>
      <details className="mt-2">
        <summary className="cursor-pointer text-note text-muted hover:text-fg2">
          {detailsLabel}
        </summary>
        <pre className="mt-1.5 max-h-40 overflow-auto rounded-item bg-code-bg px-2.5 py-2 font-mono text-code whitespace-pre-wrap break-all text-fg2">
          {formatInput(input)}
        </pre>
      </details>
    </div>
  )
}

function scheduleToolActionKey(toolName: string): string {
  return toolName.replace(/^schedule_/, '')
}

function formatScheduleSpec(spec: unknown, locale: string): string {
  const record = asRecord(spec)
  if (record?.kind === 'cron' && typeof record.expression === 'string') {
    return `${record.expression} — ${describeCron(record.expression, locale)}`
  }
  if (record?.kind === 'once' && typeof record.at === 'number') {
    return new Date(record.at).toLocaleString(locale)
  }
  return formatInput(spec)
}

function permissionModeLabel(t: (key: string) => string, mode: PermissionMode): string {
  return t(`approval.schedule.permission.${mode}`)
}

/** `schedule_*` 审批：可读摘要（标题、计划、项目、权限）。 */
function ScheduleApprovalBody({
  toolName,
  input,
}: {
  readonly toolName: string
  readonly input: unknown
}) {
  const { t, i18n } = useTranslation('session')
  const record = asRecord(input)
  const permissionMode =
    record?.permissionMode === 'read-only' ||
    record?.permissionMode === 'auto' ||
    record?.permissionMode === 'full-access'
      ? record.permissionMode
      : undefined
  const isFull = permissionMode === 'full-access'
  const showSpec = toolName !== 'schedule_remove' && toolName !== 'schedule_set_enabled'
  return (
    <div className="mb-2 rounded-item bg-sunk px-3 py-2.5" data-testid="schedule-approval-body">
      <dl className="flex flex-col gap-2 text-ui">
        {typeof record?.title === 'string' && record.title !== '' && (
          <div>
            <dt className="text-note text-muted">{t('approval.schedule.field.title')}</dt>
            <dd className="mt-0.5 font-medium text-fg">{record.title}</dd>
          </div>
        )}
        {showSpec && record?.spec !== undefined && (
          <div>
            <dt className="text-note text-muted">{t('approval.schedule.field.schedule')}</dt>
            <dd className="mt-0.5 text-fg2">{formatScheduleSpec(record.spec, i18n.language)}</dd>
          </div>
        )}
        {typeof record?.projectPath === 'string' && record.projectPath !== '' && (
          <div>
            <dt className="text-note text-muted">{t('approval.schedule.field.project')}</dt>
            <dd className="mt-0.5 break-all font-mono text-code text-fg2">{record.projectPath}</dd>
          </div>
        )}
        {toolName === 'schedule_set_enabled' && typeof record?.enabled === 'boolean' && (
          <div>
            <dt className="text-note text-muted">{t('approval.schedule.field.enabled')}</dt>
            <dd className="mt-0.5 text-fg2">
              {record.enabled
                ? t('approval.schedule.enabled.true')
                : t('approval.schedule.enabled.false')}
            </dd>
          </div>
        )}
        {typeof record?.taskId === 'string' &&
          (toolName === 'schedule_remove' || toolName === 'schedule_set_enabled') && (
            <div>
              <dt className="text-note text-muted">{t('approval.schedule.field.taskId')}</dt>
              <dd className="mt-0.5 font-mono text-code text-fg2">{record.taskId}</dd>
            </div>
          )}
        {permissionMode !== undefined && (
          <div>
            <dt className="text-note text-muted">{t('approval.schedule.field.permission')}</dt>
            <dd
              className={cn('mt-0.5 font-medium', isFull ? 'text-danger' : 'text-fg')}
              data-testid="schedule-approval-permission"
            >
              {permissionModeLabel(t, permissionMode)}
              {isFull && (
                <span className="ml-1 text-note font-normal text-danger">
                  — {t('approval.schedule.permission.fullAccessEmphasis')}
                </span>
              )}
            </dd>
          </div>
        )}
      </dl>
    </div>
  )
}

/** 文案按操作的类别区分：运行命令、改文件，其他。 */
function wording(approval: PendingApproval): 'command' | 'write' | 'other' {
  if (approval.tool.category === 'execute' || approval.preview?.command !== undefined)
    return 'command'
  if (approval.tool.category === 'write') return 'write'
  return 'other'
}

function Option({
  index,
  hint,
  disabled,
  onSelect,
  children,
}: {
  readonly index: number
  readonly hint?: string
  readonly disabled: boolean
  readonly onSelect: () => void
  readonly children: ReactNode
}) {
  return (
    <li>
      <button
        type="button"
        disabled={disabled}
        onClick={onSelect}
        className="flex w-full items-center gap-3 rounded-item px-2.5 py-2 text-left text-ui text-fg transition-colors hover:bg-hover disabled:opacity-45"
      >
        <span
          aria-hidden
          className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-sunk2 font-mono text-caption text-fg2"
        >
          {index}
        </span>
        <span className="min-w-0 flex-1">{children}</span>
        {hint && <Kbd aria-hidden>{hint}</Kbd>}
      </button>
    </li>
  )
}

/** 一张审批卡片；委派卡片也复用它显示子运行的审批。 */
export function ApprovalCard({
  approval,
  active,
  onResolve,
}: {
  readonly approval: PendingApproval
  readonly active: boolean
  readonly onResolve?:
    | ((approvalId: string, decision: ApprovalDecision, feedback?: string) => Promise<boolean>)
    | undefined
}) {
  const { t } = useTranslation('session')
  const { t: tc } = useTranslation('common')
  const resolveActiveApproval = useSessionStore((s) => s.resolveApproval)
  const resolveApproval = onResolve ?? resolveActiveApproval
  const [feedback, setFeedback] = useState('')
  const [denying, setDenying] = useState(false)
  const [busy, setBusy] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const { preview, tool } = approval
  const kind = wording(approval)
  const noCheckpoint = approval.kind === 'no_checkpoint'
  const overridable = approval.overridable !== false
  // 第三方工具（MCP）只允许逐次放行：参数无法被内置守卫完整理解，「始终允许」会退化成按工具名全局放行。
  const alwaysAllowed = !noCheckpoint && overridable && tool.trust !== 'third-party'
  const sandbox = approval.sandbox
  const sandboxInfo = sandbox ? sandboxLabels(tc, sandbox) : undefined
  const paths = approval.targets.paths ?? []

  const decide = async (decision: ApprovalDecision, note = '') => {
    if (busy) return
    setBusy(true)
    await resolveApproval(approval.approvalId, decision, note.trim())
    setBusy(false)
  }
  const openDeny = () => {
    setDenying(true)
    queueMicrotask(() => field.current?.focus())
  }

  // 键盘：1 / Enter 允许一次，2 以后不再询问，3 打开说明输入框，Esc 拒绝
  const keys = useRef({ decide, openDeny, feedback })
  keys.current = { decide, openDeny, feedback }
  useEffect(() => {
    if (!active) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      if (document.querySelector('[role="dialog"]:not([aria-hidden="true"]), [role="menu"]')) return
      // 输入框里的按键留给输入框（含刚打开、还是空的搜索框与消息输入框）。
      if (isEditableTarget(event.target)) return
      const k = keys.current
      if (event.key === 'Escape') {
        event.preventDefault()
        void k.decide('deny', k.feedback)
        return
      }
      // Enter 让给已聚焦的控件：焦点在“不运行”等按钮上时，原生激活不能变成“允许一次”。
      if (event.key === 'Enter' && isInteractiveTarget(event.target)) return
      const action =
        event.key === '1' || event.key === 'Enter'
          ? () => void k.decide(ApprovalDecisions.ALLOW_ONCE)
          : event.key === '2' && alwaysAllowed
            ? () => void k.decide(ApprovalDecisions.ALLOW_PROJECT)
            : event.key === '3'
              ? k.openDeny
              : undefined
      if (!action) return
      event.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active, alwaysAllowed])

  const scheduleTool = isScheduleToolName(tool.name)
  const title = noCheckpoint
    ? t('approval.ask.noCheckpoint')
    : scheduleTool
      ? t(`approval.ask.schedule.${scheduleToolActionKey(tool.name)}`, {
          defaultValue: t('approval.ask.schedule.other'),
        })
      : t(`approval.ask.${kind}`)
  const verb = kind === 'command' ? 'run' : 'allow'
  const reason = scheduleTool
    ? t('approval.reason.schedule.default')
    : t(`approval.reason.${approval.reasonCode}`, {
        defaultValue: t('approval.reason.unknown'),
      })

  return (
    <article
      aria-label={t('approval.title', { name: tool.name })}
      className="rounded-approval bg-raise p-4 shadow-2"
    >
      <div className="mb-3 flex items-baseline justify-between gap-3">
        <h3 className="text-heading text-fg">{title}</h3>
        <span className="shrink-0 font-mono text-note text-muted">{tool.name}</span>
      </div>
      {approval.classifierNote && (
        <div
          data-testid="approval-classifier-note"
          className="mb-2 rounded-item border border-warn/30 bg-warn-soft px-2.5 py-1.5 text-note text-fg"
        >
          <span className="font-medium">
            {t(`approval.classifier.risk.${approval.classifierNote.riskLevel}`)}
          </span>
          <span className="ml-1.5 text-fg2">{approval.classifierNote.reason}</span>
        </div>
      )}
      {noCheckpoint && (
        <div className="mb-2 text-ui text-fg2">
          {t('approval.noCheckpoint', { name: tool.name })}
        </div>
      )}
      {preview?.command !== undefined ? (
        <pre className="mb-2 max-h-40 overflow-auto rounded-item bg-sunk px-3 py-2 font-mono text-code whitespace-pre-wrap break-all text-fg">
          <span aria-hidden className="text-faint select-none">
            ${' '}
          </span>
          {preview.command}
        </pre>
      ) : preview?.diff !== undefined ? (
        <figure className="mb-2">
          <figcaption className="sr-only">{t('approval.diff')}</figcaption>
          <pre className="max-h-56 overflow-auto rounded-item bg-sunk px-3 py-2 font-mono text-code whitespace-pre text-fg2">
            {preview.diff}
          </pre>
        </figure>
      ) : paths.length > 0 ? (
        <ul className="mb-2 flex flex-col gap-1 rounded-item bg-sunk px-3 py-2 font-mono text-code text-fg">
          {paths.map((path) => (
            <li key={path} className="break-all">
              {path}
            </li>
          ))}
        </ul>
      ) : tool.name === 'delegate' ? (
        <DelegateApprovalBody
          input={approval.input}
          detailsLabel={t('approval.delegate.details')}
        />
      ) : scheduleTool ? (
        <ScheduleApprovalBody toolName={tool.name} input={approval.input} />
      ) : (
        <figure className="mb-2">
          <figcaption className="sr-only">{t('approval.input')}</figcaption>
          <pre className="max-h-40 overflow-auto rounded-item bg-sunk px-3 py-2 font-mono text-code whitespace-pre-wrap break-all text-fg2">
            {formatInput(approval.input)}
          </pre>
        </figure>
      )}
      {preview?.summary && preview.command === undefined && (
        <div className="mb-1 text-ui text-fg2">{preview.summary}</div>
      )}
      {sandbox && sandboxInfo && (
        <div
          data-testid="approval-sandbox"
          className="mb-3 flex flex-col gap-1.5 rounded-item bg-sunk px-3 py-2"
        >
          <SandboxBadge execution={sandbox} />
          {sandboxInfo.warning && <p className="text-note text-muted">{sandboxInfo.warning}</p>}
        </div>
      )}
      <div className="mb-3 text-note text-muted">
        {t('approval.reasonLabel')}: {reason}
      </div>
      <ol aria-label={t('approval.options')} className="-mx-1 flex flex-col">
        <Option
          index={1}
          hint={t('approval.key.enter')}
          disabled={busy}
          onSelect={() => void decide(ApprovalDecisions.ALLOW_ONCE)}
        >
          {noCheckpoint ? t('approval.option.continueOnce') : t(`approval.option.${verb}Once`)}
        </Option>
        {alwaysAllowed && (
          <Option
            index={2}
            disabled={busy}
            onSelect={() => void decide(ApprovalDecisions.ALLOW_PROJECT)}
          >
            {t(`approval.option.${verb}Always`)}
            <span className="ml-1.5 text-note text-muted">{t('approval.scope.project')}</span>
          </Option>
        )}
        <Option index={3} hint={t('approval.key.esc')} disabled={busy} onSelect={openDeny}>
          {noCheckpoint ? t('approval.option.dontContinue') : t(`approval.option.${verb}Deny`)}
        </Option>
      </ol>
      {denying && (
        <form
          className={cn('mt-2 flex items-end gap-2')}
          onSubmit={(e) => {
            e.preventDefault()
            void decide('deny', feedback)
          }}
        >
          <textarea
            ref={field}
            rows={2}
            aria-label={t('approval.feedback')}
            placeholder={t('approval.feedbackPlaceholder')}
            value={feedback}
            maxLength={APPROVAL_FEEDBACK_MAX_LENGTH}
            onChange={(e) => setFeedback(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
              e.preventDefault()
              void decide('deny', feedback)
            }}
            className="min-h-14 flex-1 resize-none rounded-item bg-sunk px-3 py-2 text-ui text-fg outline-none placeholder:text-faint"
          />
          <button
            type="submit"
            disabled={busy}
            className="h-8 shrink-0 rounded-item bg-ink px-3 text-ui font-medium text-ink-fg hover:opacity-85 disabled:opacity-45"
          >
            {t('approval.submit')}
          </button>
        </form>
      )}
    </article>
  )
}

/** 当前会话的未决审批；没有时不显示。含子运行审批（成员输出已进消息流，不再挂在委派卡片上）。 */
export function ApprovalList() {
  const { t } = useTranslation('session')
  const approvals = useSessionStore((s) =>
    s.activeSessionId === undefined ? NONE : (s.approvals[s.activeSessionId] ?? NONE),
  )
  if (approvals.length === 0) return null
  return (
    <section aria-label={t('approval.region')} className="flex flex-col gap-3.5">
      {approvals.map((approval) => (
        <ApprovalCard
          key={approval.approvalId}
          approval={approval}
          active={approvals[0]?.approvalId === approval.approvalId}
        />
      ))}
    </section>
  )
}
