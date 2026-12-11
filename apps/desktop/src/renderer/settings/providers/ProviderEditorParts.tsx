/** 供应商编辑弹窗的表单子组件（M11-06 从 ProviderEditor.tsx 拆出）。 */
import { Check, ExternalLink, TriangleAlert } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  MIN_CONTEXT_WINDOW,
  type ModelCompat,
  type ProviderKind,
  type RemoteModel,
  type ThinkingFormat,
} from '@cairn/protocol'
import { Button, cn, ConfirmDialog, SegmentedControl, Spinner } from '../../ui/index.js'
import { inputClass, selectClass } from '../Field.js'
import { failuresOf, Labeled, useErrorText, type KeyStatus, type TestSummary } from './shared.js'

export const KINDS: readonly ProviderKind[] = ['anthropic', 'openai', 'gemini']
const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'] as const
const THINKING_FORMATS: readonly ThinkingFormat[] = [
  'openai',
  'deepseek',
  'qwen',
  'openrouter',
  'zai',
]

/** 不可用的具体原因对应的文案 key（M6-04）；未知原因回退到通用说明。 */
function unavailableHintKey(reason: KeyStatus['reason']): string {
  switch (reason) {
    case 'insecure-linux-backend':
    case 'unknown-linux-backend':
    case 'system-encryption-unavailable':
      return `providers.key.unavailable.${reason}`
    default:
      return 'providers.key.unavailable'
  }
}

function KeysLink({ href }: { readonly href: string }) {
  const { t } = useTranslation('settings')
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex items-center gap-1 text-note text-muted transition-colors hover:text-fg [&_svg]:size-3"
    >
      {t('providers.key.getKey')}
      <ExternalLink />
    </a>
  )
}

export function KeyField({
  status,
  secret,
  optional = false,
  keysUrl,
  autoFocus = false,
  onSecret,
}: {
  readonly status: KeyStatus | undefined
  readonly secret: string | undefined
  /** 本机服务通常不需要 Key。 */
  readonly optional?: boolean
  readonly keysUrl?: string | undefined
  readonly autoFocus?: boolean
  readonly onSecret: (secret: string | undefined) => void
}) {
  const { t } = useTranslation('settings')
  const id = useId()
  const unavailable = status?.available === false
  const action = keysUrl ? <KeysLink href={keysUrl} /> : undefined
  if (status?.configured && secret === undefined) {
    return (
      <Labeled label={t('providers.field.key')} action={action}>
        <div className={cn(inputClass, 'flex items-center gap-2 pr-1 font-mono text-ui')}>
          <span className="flex-1 truncate">
            {status.last4 ? t('providers.key.masked', { last4: status.last4 }) : '••••••••'}
          </span>
          <span className="font-sans text-note whitespace-nowrap text-muted">
            {t('providers.key.saved')}
          </span>
          <Button variant="ghost" size="sm" className="h-[26px]" onClick={() => onSecret('')}>
            {t('providers.key.replace')}
          </Button>
        </div>
      </Labeled>
    )
  }
  return (
    <Labeled
      label={t('providers.field.key')}
      labelFor={id}
      action={action}
      hint={
        unavailable
          ? t(unavailableHintKey(status?.reason))
          : optional
            ? t('providers.key.optionalHint')
            : t('providers.key.hint')
      }
    >
      <div className="flex items-center gap-2">
        <input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          disabled={unavailable}
          data-autofocus={autoFocus || undefined}
          value={secret ?? ''}
          placeholder={
            optional ? t('providers.key.optionalPlaceholder') : t('providers.key.placeholder')
          }
          onChange={(e) => onSecret(e.target.value)}
          className={cn(inputClass, 'font-mono text-ui')}
        />
        {status?.configured && (
          <Button variant="ghost" size="sm" onClick={() => onSecret(undefined)}>
            {t('providers.key.keep')}
          </Button>
        )}
      </div>
    </Labeled>
  )
}

/** 测试全部已启用的模型：每个模型各发一次请求，先确认。 */
export function TestAllButton({
  count,
  disabled,
  onConfirm,
}: {
  readonly count: number
  readonly disabled: boolean
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  return (
    <ConfirmDialog
      trigger={
        <Button variant="ghost" size="sm" disabled={disabled}>
          {t('providers.test.all', { count })}
        </Button>
      }
      icon={<TriangleAlert />}
      title={t('providers.test.allTitle', { count })}
      description={t('providers.test.allDescription')}
      cancelLabel={tc('action.cancel')}
      confirmLabel={t('providers.test.allConfirm')}
      closeOnConfirm
      onConfirm={onConfirm}
    />
  )
}

export function TestBar({
  outcomes,
  testing,
  progress,
  disabled,
  enabledCount,
  onTest,
  onTestAll,
}: {
  readonly outcomes: TestSummary | undefined
  readonly testing: boolean
  readonly progress: { readonly done: number; readonly total: number } | undefined
  readonly disabled: boolean
  readonly enabledCount: number
  readonly onTest: () => void
  readonly onTestAll: () => void
}) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const failures = failuresOf(outcomes)
  const latencyMs = (outcomes ?? []).reduce(
    (slowest, outcome) => Math.max(slowest, outcome.result.latencyMs ?? 0),
    0,
  )
  const total = outcomes?.length ?? 0
  const idle = outcomes === undefined || testing
  return (
    <div
      role="status"
      className={cn(
        'flex items-center gap-2.5 text-ui text-fg2',
        idle
          ? 'px-0 py-0'
          : cn('rounded-item px-2.5 py-2', failures.length === 0 ? 'bg-ok-soft' : 'bg-danger-soft'),
      )}
    >
      {testing ? (
        <>
          <Spinner />
          <span>
            {t('providers.test.running', {
              done: progress?.done ?? 0,
              total: progress?.total ?? 0,
            })}
          </span>
        </>
      ) : outcomes === undefined ? (
        <span className="text-muted">{t('providers.test.idle')}</span>
      ) : failures.length === 0 ? (
        <>
          <Check className="size-3.5 text-ok" strokeWidth={2.2} />
          <span className="min-w-0">
            <b className="font-medium text-ok">
              {total === 1 ? t('providers.test.okOne') : t('providers.test.ok', { count: total })}
            </b>
            {' · '}
            {total === 1
              ? t('providers.test.okModel', { name: outcomes[0]!.modelId, ms: latencyMs })
              : t('providers.test.latency', { ms: latencyMs })}
          </span>
        </>
      ) : (
        <>
          <TriangleAlert className="size-3.5 shrink-0 text-danger" />
          <span className="min-w-0">
            <b className="font-medium text-danger">
              {total === 1
                ? t('providers.test.failedOne')
                : t('providers.test.failed', { failed: failures.length, total })}
            </b>
            {' · '}
            {t('providers.test.failedModel', {
              name: failures[0]!.modelId,
              reason: errorText(failures[0]!.error),
            })}
            {failures.length > 1 && ` ${t('providers.test.more', { count: failures.length - 1 })}`}
          </span>
        </>
      )}
      <span className="flex-1" />
      {enabledCount > 1 && (
        <TestAllButton count={enabledCount} disabled={disabled || testing} onConfirm={onTestAll} />
      )}
      <Button variant="ghost" size="sm" disabled={disabled || testing} onClick={onTest}>
        {outcomes === undefined ? t('providers.test.run') : t('providers.test.again')}
      </Button>
    </div>
  )
}

export function ManualModel({
  onAdd,
  defaultContext,
}: {
  readonly onAdd: (model: RemoteModel) => void
  readonly defaultContext: number
}) {
  const { t } = useTranslation('settings')
  const [id, setId] = useState('')
  const [context, setContext] = useState(String(defaultContext))
  const contextValue = Number(context)
  const valid =
    id.trim() !== '' && Number.isInteger(contextValue) && contextValue >= MIN_CONTEXT_WINDOW
  return (
    <div className="flex items-center gap-2">
      <input
        aria-label={t('providers.manual.id')}
        placeholder={t('providers.manual.id')}
        value={id}
        spellCheck={false}
        onChange={(e) => setId(e.target.value)}
        className={cn(inputClass, 'h-8 flex-1 font-mono text-note')}
      />
      <input
        aria-label={t('providers.manual.context')}
        inputMode="numeric"
        value={context}
        onChange={(e) => setContext(e.target.value.replace(/[^\d]/g, ''))}
        className={cn(inputClass, 'h-8 w-24 font-mono text-note')}
      />
      <Button
        size="sm"
        disabled={!valid}
        onClick={() => {
          onAdd({ id: id.trim(), contextWindow: contextValue })
          setId('')
        }}
      >
        {t('providers.manual.add')}
      </Button>
    </div>
  )
}

export function CompatOptions({
  compat,
  onChange,
}: {
  readonly compat: ModelCompat | undefined
  readonly onChange: (compat: ModelCompat) => void
}) {
  const { t } = useTranslation('settings')
  const set = <K extends keyof ModelCompat>(key: K, value: ModelCompat[K] | undefined) => {
    const next: Record<string, unknown> = { ...compat }
    if (value === undefined) delete next[key]
    else next[key] = value
    onChange(next as ModelCompat)
  }
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Labeled label={t('providers.compat.thinkingFormat')}>
        <select
          aria-label={t('providers.compat.thinkingFormat')}
          className={cn(selectClass, 'h-8 text-ui')}
          value={compat?.thinkingFormat ?? ''}
          onChange={(e) =>
            set('thinkingFormat', (e.target.value || undefined) as ThinkingFormat | undefined)
          }
        >
          <option value="">{t('providers.compat.auto')}</option>
          {THINKING_FORMATS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </Labeled>
      <Labeled label={t('providers.compat.maxTokensField')}>
        <select
          aria-label={t('providers.compat.maxTokensField')}
          className={cn(selectClass, 'h-8 text-ui')}
          value={compat?.maxTokensField ?? ''}
          onChange={(e) =>
            set('maxTokensField', (e.target.value || undefined) as ModelCompat['maxTokensField'])
          }
        >
          <option value="">{t('providers.compat.auto')}</option>
          {MAX_TOKENS_FIELDS.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </select>
      </Labeled>
      {(
        [
          'requiresReasoningContentOnAssistantMessages',
          'supportsDeveloperRole',
          'supportsUsageInStreaming',
        ] as const
      ).map((key) => (
        <Labeled key={key} label={t(`providers.compat.${key}`)}>
          <SegmentedControl
            label={t(`providers.compat.${key}`)}
            value={compat?.[key] === undefined ? 'auto' : compat[key] ? 'yes' : 'no'}
            options={[
              { value: 'auto', label: t('providers.compat.auto') },
              { value: 'yes', label: t('providers.compat.yes') },
              { value: 'no', label: t('providers.compat.no') },
            ]}
            onChange={(v) => set(key, v === 'auto' ? undefined : v === 'yes')}
          />
        </Labeled>
      ))}
    </div>
  )
}
