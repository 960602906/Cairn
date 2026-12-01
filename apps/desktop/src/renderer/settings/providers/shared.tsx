/** 模型供应商设置页共用的展示小件、图标、标签与删除确认按钮。 */
import { Puzzle, Trash2 } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { translateError } from '@cairn/i18n'
import type { ErrorInfo, IconSource, ProviderKind } from '@cairn/protocol'
import { useTranslation } from 'react-i18next'
import type { CredentialStatus, ProviderTestResult } from '../../session-store.js'
import { useOptionalSessionStore } from '../../store-context.js'
import { Button, cn, ConfirmDialog, IconButton } from '../../ui/index.js'
import { DeepseekIcon, ProviderBrandIcon } from '../ProviderBrandIcon.js'
import { BRAND_TEMPLATES, initials } from '../providers-model.js'

export type KeyStatus = CredentialStatus
export type TestResult = ProviderTestResult

/** 一次连接测试：逐个启用的模型的结果。 */
export type TestOutcome = { readonly modelId: string; readonly result: TestResult }
export type TestSummary = readonly TestOutcome[]

/** 从目录或自定义进入编辑：目录项带模板 id 与可选的接口格式。 */
export type EditorLaunch = {
  readonly kind: ProviderKind
  readonly template?: string
  readonly reuseCredentialRef?: string
}

/** 失败的那些模型；测试请求本身失败（没有结果）的模型不在里面。 */
export function failuresOf(outcomes: TestSummary | undefined) {
  return (outcomes ?? []).flatMap((outcome) =>
    outcome.result.ok
      ? []
      : [{ modelId: outcome.modelId, error: outcome.result.error as ErrorInfo }],
  )
}

export function useErrorText() {
  const { i18n } = useTranslation()
  return (error: ErrorInfo) => translateError(i18n, error)
}

/** 图标的 `data:` 地址（主进程下载的显式图标或网站图标）；还没拿到或找不到时为 undefined。 */
function useIcon(source: IconSource | undefined): string | undefined {
  const providerIcon = useOptionalSessionStore((s) => s.providerIcon)
  const key = source ? JSON.stringify(source) : ''
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly url?: string }>()
  useEffect(() => {
    if (!source || !providerIcon) return
    let cancelled = false
    void providerIcon(source).then((url) => {
      if (!cancelled) setLoaded(url === undefined ? { key } : { key, url })
    })
    return () => {
      cancelled = true
    }
    // source 每次渲染都是新对象，按内容（key）决定是否重新请求
  }, [key, providerIcon])
  return loaded?.key === key ? loaded.url : undefined
}

/** 远程图标：加载完成前和失败时显示 `fallback`，不挡住界面。 */
export function RemoteIcon({
  source,
  fallback,
  className = 'size-[64%] object-contain',
}: {
  readonly source: IconSource | undefined
  readonly fallback: ReactNode
  readonly className?: string
}) {
  const url = useIcon(source)
  const [broken, setBroken] = useState<string>()
  if (url === undefined || broken === url) return <>{fallback}</>
  return (
    <img src={url} alt="" draggable={false} onError={() => setBroken(url)} className={className} />
  )
}

const tileClass =
  'inline-grid shrink-0 place-items-center overflow-hidden rounded-[9px] bg-paper text-fg shadow-[inset_0_0_0_0.5px_var(--hair2)]'

/** 插件与目录项的图标：没有图标时用拼图符号。 */
export function PluginGlyph({
  source,
  size = 28,
}: {
  readonly source: IconSource | undefined
  readonly size?: number
}) {
  return (
    <span aria-hidden className={tileClass} style={{ width: size, height: size }}>
      <RemoteIcon source={source} fallback={<Puzzle className="size-[52%] text-muted" />} />
    </span>
  )
}

export function Logo({
  name,
  kind,
  template,
  source,
  size = 32,
}: {
  readonly name: string
  readonly kind: ProviderKind
  readonly template?: string | undefined
  /** 图标来源；官方品牌模板无需传入，中转或目录模板传入后会异步解析站点图标。 */
  readonly source?: IconSource | undefined
  readonly size?: number
}) {
  const monogram = (
    <span
      className="leading-none font-semibold tracking-tight text-fg2"
      style={{ fontSize: Math.round(size * 0.36) }}
    >
      {initials(name)}
    </span>
  )
  const brand =
    template === 'deepseek' ? (
      <DeepseekIcon className="w-[68%]" />
    ) : (
      <ProviderBrandIcon kind={kind} className="size-[58%]" />
    )
  const useMonogram = template !== undefined && !BRAND_TEMPLATES.has(template)
  return (
    <span
      aria-hidden
      title={name}
      className={tileClass}
      style={{
        width: size,
        height: size,
      }}
    >
      {source !== undefined ? (
        <RemoteIcon source={source} fallback={useMonogram ? monogram : brand} />
      ) : useMonogram ? (
        monogram
      ) : (
        brand
      )}
    </span>
  )
}

const STATUS_DOT = { ok: 'bg-ok', danger: 'bg-danger' } as const

export function StatusDot({
  tone,
  children,
}: {
  readonly tone: keyof typeof STATUS_DOT
  readonly children: ReactNode
}) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className={cn('size-1.5 rounded-full', STATUS_DOT[tone])} />
      {children}
    </span>
  )
}

export function Labeled({
  label,
  labelFor,
  hint,
  action,
  className,
  children,
}: {
  readonly label: string
  readonly labelFor?: string
  readonly hint?: ReactNode
  /** 标签行右侧的操作（如“获取 Key”链接）。 */
  readonly action?: ReactNode
  readonly className?: string
  readonly children: ReactNode
}) {
  const text = <span className="text-[12.5px] font-medium text-fg2">{label}</span>
  const head = labelFor ? (
    <label htmlFor={labelFor} className="contents">
      {text}
    </label>
  ) : (
    text
  )
  return (
    <div className={cn('flex min-w-0 flex-col gap-1.5', className)}>
      {action ? (
        <div className="flex items-center justify-between gap-2">
          {head}
          {action}
        </div>
      ) : (
        head
      )}
      {children}
      {hint && <p className="text-note leading-relaxed text-muted">{hint}</p>}
    </div>
  )
}

export function DeleteProviderButton({
  name,
  compact = false,
  onConfirm,
}: {
  readonly name: string
  readonly compact?: boolean
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  return (
    <ConfirmDialog
      trigger={
        compact ? (
          <IconButton
            label={t('providers.delete.button')}
            size="icon-sm"
            className="text-muted hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 />
          </IconButton>
        ) : (
          <Button
            variant="ghost"
            size="sm"
            className="text-danger hover:bg-danger-soft hover:text-danger"
          >
            <Trash2 />
            {t('providers.delete.button')}
          </Button>
        )
      }
      tone="danger"
      icon={<Trash2 />}
      title={t('providers.delete.title', { name })}
      description={t('providers.delete.description')}
      cancelLabel={tc('action.cancel')}
      cancelVariant="secondary"
      confirmLabel={t('providers.delete.confirm')}
      closeOnConfirm
      onConfirm={onConfirm}
    />
  )
}
