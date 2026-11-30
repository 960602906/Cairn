/**
 * 设置页“模型供应商”（M2-10、ADR-0050）。
 *
 * - 主界面自上而下：已添加的供应商卡片；可添加目录（模型厂商 / 聚合平台与中转 / 本机运行，三列格点）；
 *   页脚「自定义供应商」与供应商插件管理。不再用按接口格式的标签或“添加供应商”目录弹窗作主路径。
 * - 点未配置的目录项打开编辑弹窗，已知服务通常只需粘贴 Key（名称与 Base URL 在「高级」）；
 *   多协议中转可选接口格式，每种格式保存为独立供应商。没有预置模型的服务在填入 Key 后自动拉取模型列表。
 *   目录可由供应商插件（只有数据的 JSON 文件）扩展。
 * - 弹窗分两段：上方「接入」在已知服务路径只收 Key（及必要的区域等字段）与测试连接；
 *   自定义路径另收名称与 Base URL。下方「模型」是主内容——拉取到的与已配置的合并成可换行的卡片网格，
 *   每张卡片压成单行：左开关与显示名称，右侧弱化元信息与纯图标编辑；型号 ID 只留在参数弹窗。
 *   拉取结果保存在配置中，下次打开直接显示，不用重新拉取；手动添加收在列表底部。
 * - 测试连接默认只测一个模型（默认模型或第一个启用的）；测试全部模型要再确认一次，避免消耗额度或触发限流。
 * - 保存时先写 Key，Key 写入失败就不改设置；设置写入失败时撤回刚写入的新 Key，并就地说明。
 * - 有未保存的改动（包括新填的 Key）时，关闭弹窗要先确认。
 * - 高级区收兼容参数；已知服务路径下也把显示名与 Base URL 覆盖放在这里。
 */
import {
  findTemplateIn,
  keysUrlFor,
  regionOf,
  suggestedModelIds,
  type ProviderTemplate,
} from '@cairn/core'
import type {
  ErrorInfo,
  IconSource,
  ModelCompat,
  PluginOrigin,
  ModelProfile,
  ProviderConfig,
  ProviderKind,
  ProviderCatalogItem,
  ProviderPluginInfo,
  RemoteModel,
  ThinkingFormat,
} from '@cairn/protocol'
import {
  Check,
  ChevronRight,
  Cpu,
  ExternalLink,
  FileUp,
  Plus,
  Puzzle,
  RefreshCw,
  ShieldCheck,
  Search,
  SquarePen,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react'
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { translateError } from '@cairn/i18n'
import { useTranslation } from 'react-i18next'
import type { CredentialStatus, ProviderTestResult } from '../session-store.js'
import { useSessionStore } from '../store-context.js'
import {
  Button,
  cn,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  DialogTrigger,
  IconButton,
  SegmentedControl,
  Spinner,
  Switch,
} from '../ui/index.js'
import { inputClass, selectClass } from './Field.js'
import { DeepseekIcon, ProviderBrandIcon } from './ProviderBrandIcon.js'
import {
  BRAND_TEMPLATES,
  baseUrlForKind,
  catalogGroups,
  catalogOf,
  configOf,
  credentialRefFor,
  defaultProviderIdForKind,
  draftOf,
  enabledModelIdsOf,
  formatTokens,
  genericDraftFor,
  hostOf,
  iconSourceOf,
  initials,
  OFFICIAL_CATALOG_PAGE,
  pluginIconSourceOf,
  LOCAL_AUTO_ENABLE_LIMIT,
  modelRowsOf,
  newDraftForTemplate,
  problemsOf,
  profileFrom,
  remainingKindsForTemplate,
  slugId,
  sourceOf,
  supportedKinds,
  templatesOf,
  testTargetOf,
  uniqueProviderId,
  type ModelRow,
  type ProviderDraft,
} from './providers-model.js'
import { SettingsHeader } from './SettingsPage.js'

type KeyStatus = CredentialStatus
type TestResult = ProviderTestResult

/** 一次连接测试：逐个启用的模型的结果。 */
type TestOutcome = { readonly modelId: string; readonly result: TestResult }
type TestSummary = readonly TestOutcome[]

/** 失败的那些模型；测试请求本身失败（没有结果）的模型不在里面。 */
function failuresOf(outcomes: TestSummary | undefined) {
  return (outcomes ?? []).flatMap((outcome) =>
    outcome.result.ok
      ? []
      : [{ modelId: outcome.modelId, error: outcome.result.error as ErrorInfo }],
  )
}

const KINDS: readonly ProviderKind[] = ['anthropic', 'openai', 'gemini']
const MAX_TOKENS_FIELDS = ['max_tokens', 'max_completion_tokens'] as const
const THINKING_FORMATS: readonly ThinkingFormat[] = [
  'openai',
  'deepseek',
  'qwen',
  'openrouter',
  'zai',
]

function useErrorText() {
  const { i18n } = useTranslation()
  return (error: ErrorInfo) => translateError(i18n, error)
}

/** 图标的 `data:` 地址（主进程下载的显式图标或网站图标）；还没拿到或找不到时为 undefined。 */
function useIcon(source: IconSource | undefined): string | undefined {
  const providerIcon = useSessionStore((s) => s.providerIcon)
  const key = source ? JSON.stringify(source) : ''
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly url?: string }>()
  useEffect(() => {
    if (!source) return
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
function RemoteIcon({
  source,
  fallback,
}: {
  readonly source: IconSource | undefined
  readonly fallback: ReactNode
}) {
  const url = useIcon(source)
  const [broken, setBroken] = useState<string>()
  if (url === undefined || broken === url) return <>{fallback}</>
  return (
    <img
      src={url}
      alt=""
      draggable={false}
      onError={() => setBroken(url)}
      className="size-[64%] object-contain"
    />
  )
}

const tileClass =
  'inline-grid shrink-0 place-items-center overflow-hidden rounded-[9px] bg-paper text-fg shadow-[inset_0_0_0_0.5px_var(--hair2)]'

/** 插件与目录项的图标：没有图标时用拼图符号。 */
function PluginGlyph({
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

function Logo({
  name,
  kind,
  template,
  source,
  size = 32,
}: {
  readonly name: string
  readonly kind: ProviderKind
  readonly template?: string | undefined
  /** 目录项的图标依据；内置品牌图标的四个模板不需要。 */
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
      {template === 'deepseek' && source?.icon === undefined ? (
        <DeepseekIcon className="w-[68%]" />
      ) : template !== undefined && (!BRAND_TEMPLATES.has(template) || source?.icon) ? (
        <RemoteIcon source={source} fallback={monogram} />
      ) : (
        <ProviderBrandIcon kind={kind} className="size-[58%]" />
      )}
    </span>
  )
}

const TAG_TONE = { ok: 'bg-ok-soft text-ok', warn: 'bg-warn-soft text-warn' } as const

function Tag({ tone, children }: { tone: keyof typeof TAG_TONE; children: ReactNode }) {
  return (
    <span
      className={cn(
        'inline-flex h-[18px] items-center rounded-[5px] px-1.5 text-[11px] font-medium whitespace-nowrap',
        TAG_TONE[tone],
      )}
    >
      {children}
    </span>
  )
}

const STATUS_DOT = { ok: 'bg-ok', danger: 'bg-danger' } as const

function Status({ tone, children }: { tone: keyof typeof STATUS_DOT; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <i className={cn('size-1.5 rounded-full', STATUS_DOT[tone])} />
      {children}
    </span>
  )
}

function Labeled({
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

function DeleteProvider({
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
    <Dialog>
      <DialogTrigger asChild>
        {compact ? (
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
        )}
      </DialogTrigger>
      <DialogContent tone="danger" icon={<Trash2 />}>
        <DialogTitle>{t('providers.delete.title', { name })}</DialogTitle>
        <DialogDescription>{t('providers.delete.description')}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant="danger" onClick={onConfirm}>
              {t('providers.delete.confirm')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function ProviderCard({
  provider,
  template,
  iconSource,
  isDefault,
  keyStatus,
  result,
  providers,
  onEdit,
  onDelete,
  onAddProtocol,
}: {
  readonly provider: ProviderConfig
  readonly template: ProviderTemplate | undefined
  readonly iconSource: IconSource | undefined
  readonly isDefault: boolean
  readonly keyStatus: KeyStatus | undefined
  readonly result: TestSummary | undefined
  readonly providers: readonly ProviderConfig[]
  readonly onEdit: () => void
  readonly onDelete: () => void
  readonly onAddProtocol: (template: ProviderTemplate, kind: ProviderKind) => void
}) {
  const { t } = useTranslation('settings')
  const enabled = provider.models.filter((model) => model.enabled !== false).length
  const missingKey = provider.credentialRef !== undefined && keyStatus?.configured === false
  const failed = failuresOf(result)
  const remaining = template ? remainingKindsForTemplate(template, providers) : []
  const showProtocol =
    (template !== undefined && supportedKinds(template).length > 1) ||
    providers.filter((p) => p.displayName === provider.displayName).length > 1
  return (
    <li className="group flex items-center gap-3 rounded-card bg-raise px-4 py-3 shadow-raise transition-colors hover:bg-sunk">
      <Logo
        name={provider.displayName}
        kind={provider.kind}
        template={provider.template}
        source={iconSource}
        size={34}
      />
      <button type="button" onClick={onEdit} className="min-w-0 flex-1 text-left">
        <span className="block truncate text-[14px] font-medium text-fg">
          {provider.displayName}
        </span>
        <span className="mt-0.5 block truncate font-mono text-[11.5px] text-muted">
          {provider.baseUrl || t('providers.card.noUrl')}
          <span className="font-sans">
            {' · '}
            {t('providers.card.modelCount', {
              count: provider.models.length,
              enabled,
            })}
          </span>
        </span>
      </button>
      <span className="flex shrink-0 items-center gap-2.5 text-note text-muted">
        {showProtocol && <SmallTag>{t(`providers.kind.${provider.kind}.name`)}</SmallTag>}
        {isDefault && <Tag tone="ok">{t('providers.default')}</Tag>}
        {missingKey && <Tag tone="warn">{t('providers.noKey')}</Tag>}
        {result &&
          (failed.length > 0 ? (
            <Status tone="danger">{t('providers.status.failed')}</Status>
          ) : (
            <Status tone="ok">{t('providers.status.ok')}</Status>
          ))}
        {template && remaining.length > 0 && (
          <Button
            variant="ghost"
            size="sm"
            className="h-7 text-note"
            onClick={() => onAddProtocol(template, remaining[0]!)}
          >
            {t('providers.addOtherProtocol')}
          </Button>
        )}
      </span>
      <span className="flex shrink-0 items-center gap-0.5">
        <IconButton label={t('providers.edit')} size="icon-sm" onClick={onEdit}>
          <SquarePen />
        </IconButton>
        <DeleteProvider compact name={provider.displayName} onConfirm={onDelete} />
      </span>
    </li>
  )
}

/** 不可用的具体原因对应的文案 key（M6-04）；未知原因回退到通用说明。 */
function unavailableHintKey(reason: CredentialStatus['reason']): string {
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

function KeyField({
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
        <div className={cn(inputClass, 'flex items-center gap-2 pr-1 font-mono text-[13px]')}>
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
          className={cn(inputClass, 'font-mono text-[13px]')}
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
function TestAllButton({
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
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" disabled={disabled}>
          {t('providers.test.all', { count })}
        </Button>
      </DialogTrigger>
      <DialogContent icon={<TriangleAlert />}>
        <DialogTitle>{t('providers.test.allTitle', { count })}</DialogTitle>
        <DialogDescription>{t('providers.test.allDescription')}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant="primary" onClick={onConfirm}>
              {t('providers.test.allConfirm')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function TestBar({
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
        'flex items-center gap-2.5 text-[13px] text-fg2',
        idle
          ? 'px-0 py-0'
          : cn(
              'rounded-[9px] px-2.5 py-2',
              failures.length === 0 ? 'bg-ok-soft' : 'bg-danger-soft',
            ),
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

/** 从目录或自定义进入编辑：目录项带模板 id 与可选的接口格式。 */
type EditorLaunch = {
  readonly kind: ProviderKind
  readonly template?: string
  readonly reuseCredentialRef?: string
}

const pickRowClass =
  'flex w-full items-center gap-2.5 rounded-[10px] bg-sunk px-2.5 py-2.5 text-left transition-colors hover:bg-hover'

function SmallTag({ children }: { readonly children: ReactNode }) {
  return (
    <span className="inline-flex h-[17px] shrink-0 items-center rounded-[5px] bg-paper px-1.5 text-[10.5px] font-medium whitespace-nowrap text-muted shadow-[inset_0_0_0_0.5px_var(--hair2)]">
      {children}
    </span>
  )
}

function ServiceTile({
  template,
  pluginName,
  onPick,
}: {
  readonly template: ProviderTemplate
  readonly pluginName: string | undefined
  readonly onPick: () => void
}) {
  const { t } = useTranslation('settings')
  return (
    <li>
      <button type="button" onClick={onPick} className={pickRowClass}>
        <Logo
          name={template.displayName}
          kind={template.kind}
          template={template.id}
          source={iconSourceOf(template)}
          size={28}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[13.5px] font-medium text-fg">
            {template.displayName}
          </span>
          <span className="block truncate font-mono text-[11.5px] text-muted">
            {hostOf(template.baseUrl)}
          </span>
        </span>
        {pluginName !== undefined && <SmallTag>{t('providers.add.pluginTag')}</SmallTag>}
        {!template.requiresKey && <SmallTag>{t('providers.add.noKeyTag')}</SmallTag>}
        <ChevronRight className="size-4 shrink-0 text-faint" />
      </button>
    </li>
  )
}

function RemovePlugin({
  plugin,
  onConfirm,
}: {
  readonly plugin: ProviderPluginInfo
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  return (
    <Dialog>
      <DialogTrigger asChild>
        <IconButton
          label={t('providers.plugins.remove', { name: plugin.name })}
          size="icon-sm"
          className="text-muted hover:bg-danger-soft hover:text-danger"
        >
          <Trash2 />
        </IconButton>
      </DialogTrigger>
      <DialogContent tone="danger" icon={<Trash2 />}>
        <DialogTitle>{t('providers.plugins.removeTitle', { name: plugin.name })}</DialogTitle>
        <DialogDescription>{t('providers.plugins.removeDescription')}</DialogDescription>
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <DialogClose asChild>
            <Button variant="danger" onClick={onConfirm}>
              {t('providers.plugins.removeConfirm')}
            </Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 插件网站：显示主机名的文字链接，用系统浏览器打开。 */
function HomepageLink({ href }: { readonly href: string }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="inline-flex min-w-0 items-center gap-0.5 text-accent underline-offset-2 hover:underline [&_svg]:size-3 [&_svg]:shrink-0"
    >
      <span className="truncate">{hostOf(href)}</span>
      <ExternalLink />
    </a>
  )
}

/** 实际来源的标记：官方只给从官方目录安装、声明为官方且未改动的插件，不取自插件内容。 */
function OriginBadge({ origin }: { readonly origin: PluginOrigin | undefined }) {
  const { t } = useTranslation('settings')
  const value = origin ?? 'local'
  if (value === 'official') {
    return (
      <span className="inline-flex h-[17px] shrink-0 items-center gap-0.5 rounded-[5px] bg-ok-soft px-1.5 text-[10.5px] font-medium whitespace-nowrap text-ok [&_svg]:size-3">
        <ShieldCheck />
        {t('providers.plugins.origin.official')}
      </span>
    )
  }
  return <SmallTag>{t(`providers.plugins.origin.${value}`)}</SmallTag>
}

/** 作者与网站：作者是插件自述的显示名，网站是可点击的文字链接。 */
function PluginMeta({
  author,
  homepage,
}: {
  readonly author: string | undefined
  readonly homepage: string | undefined
}) {
  const { t } = useTranslation('settings')
  if (!author && !homepage) return null
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-[11.5px] text-muted">
      {author && <span className="truncate">{t('providers.plugins.author', { author })}</span>}
      {author && homepage && <span aria-hidden>·</span>}
      {homepage && <HomepageLink href={homepage} />}
    </span>
  )
}

/** 安装前的预览：插件的服务与 Key 会发送到的全部地址；确认后由 `install` 写入。 */
interface PluginPreview {
  readonly plugin: ProviderPluginInfo
  readonly replaces: boolean
  readonly origin: 'catalog' | 'file'
  readonly install: () => Promise<{ readonly ok: true } | { readonly ok: false; error: ErrorInfo }>
}

/** 一个服务会收到 Key 的地址：默认地址与各接入点，去重。 */
const addressesOf = (template: ProviderTemplate): readonly string[] => [
  ...new Set([
    template.baseUrl,
    ...(template.regions ?? []).map((region) => region.baseUrl),
    ...supportedKinds(template).flatMap((kind) => {
      const url = template.kindBaseUrls?.[kind]
      return url ? [url] : []
    }),
  ]),
]

function PluginPreviewDialog({
  preview,
  onClose,
  onFailed,
}: {
  readonly preview: PluginPreview | undefined
  readonly onClose: () => void
  readonly onFailed: (error: ErrorInfo) => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const [busy, setBusy] = useState(false)
  const confirm = async () => {
    if (!preview) return
    setBusy(true)
    const outcome = await preview.install()
    setBusy(false)
    onClose()
    if (!outcome.ok) onFailed(outcome.error)
  }
  return (
    <Dialog open={preview !== undefined} onOpenChange={(next) => !next && onClose()}>
      <DialogContent
        icon={
          preview ? <PluginGlyph source={pluginIconSourceOf(preview.plugin)} size={22} /> : null
        }
      >
        <div className="flex items-center gap-2">
          <DialogTitle>
            {t('providers.plugins.previewTitle', { name: preview?.plugin.name ?? '' })}
          </DialogTitle>
          {preview && <OriginBadge origin={preview.plugin.origin} />}
        </div>
        <DialogDescription>
          {preview?.origin === 'catalog'
            ? t('providers.plugins.previewFromCatalog')
            : t('providers.plugins.previewFromFile')}{' '}
          {t('providers.plugins.previewDescription')}
        </DialogDescription>
        {preview && (preview.plugin.author || preview.plugin.homepage) && (
          <div className="mt-2 text-note">
            <PluginMeta author={preview.plugin.author} homepage={preview.plugin.homepage} />
          </div>
        )}
        <ul
          aria-label={t('providers.plugins.previewList')}
          className="mt-4 flex max-h-64 flex-col gap-1 overflow-y-auto"
        >
          {preview?.plugin.templates.map((template) => (
            <li
              key={template.id}
              className="flex items-start gap-2.5 rounded-[9px] bg-sunk px-2.5 py-1.5"
            >
              <Logo
                name={template.displayName}
                kind={template.kind}
                template={template.id}
                source={iconSourceOf(template)}
                size={24}
              />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium text-fg">
                  {template.displayName}
                  <span className="ml-1.5 font-normal text-faint">
                    {t(`providers.kind.${template.kind}.name`)}
                  </span>
                </span>
                {addressesOf(template).map((address) => (
                  <span key={address} className="block truncate font-mono text-[11.5px] text-muted">
                    {address}
                  </span>
                ))}
              </span>
            </li>
          ))}
        </ul>
        {preview?.replaces && (
          <p className="mt-3 text-note text-warn">{t('providers.plugins.previewReplaces')}</p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <Spinner />}
            {t('providers.plugins.installConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 官方插件目录（ADR-0050）：列出 `cairn-provider-plugins` 仓库中的插件，标出已安装与可更新的；
 * 选中后下载并预览，确认才安装。目录不可达时就地说明，可以重试，不影响其余功能。
 */
function OfficialCatalog({
  installed,
  onPreview,
}: {
  readonly installed: readonly ProviderPluginInfo[]
  readonly onPreview: (preview: PluginPreview) => void
}) {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const load = useSessionStore((s) => s.loadProviderCatalog)
  const previewPlugin = useSessionStore((s) => s.previewCatalogPlugin)
  const installPlugin = useSessionStore((s) => s.installCatalogPlugin)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<
    | { readonly status: 'loading' }
    | { readonly status: 'failed'; readonly error: ErrorInfo }
    | {
        readonly status: 'ready'
        readonly source: string
        readonly plugins: readonly ProviderCatalogItem[]
      }
  >({ status: 'loading' })
  const [opening, setOpening] = useState<string>()
  const [failure, setFailure] = useState<ErrorInfo>()

  const refresh = async () => {
    setState({ status: 'loading' })
    setFailure(undefined)
    const outcome = await load()
    setState(
      outcome.ok
        ? { status: 'ready', source: outcome.result.source, plugins: outcome.result.plugins }
        : { status: 'failed', error: outcome.error },
    )
  }

  const show = async (item: ProviderCatalogItem) => {
    setFailure(undefined)
    setOpening(item.id)
    const outcome = await previewPlugin(item.id)
    setOpening(undefined)
    if (!outcome.ok) {
      setFailure(outcome.error)
      return
    }
    const { plugin, replaces, sha256 } = outcome.result
    onPreview({
      plugin,
      replaces,
      origin: 'catalog',
      install: async () => {
        const done = await installPlugin(item.id, sha256)
        return done.ok ? { ok: true } : done
      },
    })
  }

  const installedById = new Map(installed.map((plugin) => [plugin.id, plugin]))

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) void refresh()
      }}
    >
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm" className="h-7">
          <Puzzle />
          {t('providers.catalog.browse')}
        </Button>
      </DialogTrigger>
      <DialogContent className="flex max-h-[calc(100dvh-64px)] w-[min(560px,calc(100vw-32px))] flex-col">
        <DialogTitle>{t('providers.catalog.title')}</DialogTitle>
        <DialogDescription>{t('providers.catalog.description')}</DialogDescription>
        <div className="mt-4 flex min-h-24 flex-col gap-1.5 overflow-y-auto">
          {state.status === 'loading' && (
            <p className="flex items-center gap-2 px-1 py-6 text-note text-muted">
              <Spinner />
              {t('providers.catalog.loading')}
            </p>
          )}
          {state.status === 'failed' && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[9px] bg-danger-soft px-2.5 py-2 text-note text-danger"
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                {t('providers.catalog.failed', { reason: errorText(state.error) })}
              </span>
              <Button size="sm" variant="ghost" className="h-7" onClick={() => void refresh()}>
                <RefreshCw />
                {t('providers.catalog.retry')}
              </Button>
            </div>
          )}
          {failure !== undefined && (
            <p
              role="alert"
              className="rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
            >
              {t('providers.catalog.previewFailed', { reason: errorText(failure) })}
            </p>
          )}
          {state.status === 'ready' && state.plugins.length === 0 && (
            <p className="px-1 py-6 text-note text-muted">{t('providers.catalog.empty')}</p>
          )}
          {state.status === 'ready' &&
            (['official', 'third-party'] as const).map((group) => {
              const items = state.plugins.filter((item) => item.source === group)
              if (items.length === 0) return null
              const heading =
                group === 'official'
                  ? t('providers.catalog.groupOfficial')
                  : t('providers.catalog.groupThirdParty')
              return (
                <section key={group} aria-label={heading} className="flex flex-col gap-1">
                  <h3 className="flex items-center gap-1.5 px-1 pt-1 text-[11.5px] font-medium text-muted">
                    {group === 'official' && <ShieldCheck className="size-3.5 text-ok" />}
                    {heading}
                  </h3>
                  {group === 'third-party' && (
                    <p className="px-1 text-note leading-relaxed text-muted">
                      {t('providers.catalog.thirdPartyHint')}
                    </p>
                  )}
                  <ul className="flex flex-col gap-1">
                    {items.map((item) => {
                      const current = installedById.get(item.id)
                      const update =
                        current !== undefined &&
                        item.version !== undefined &&
                        current.version !== item.version
                      return (
                        <li
                          key={item.id}
                          className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-2"
                        >
                          <PluginGlyph source={pluginIconSourceOf(item)} />
                          <span className="min-w-0 flex-1">
                            <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
                              <span className="truncate">{item.name}</span>
                              {item.version && (
                                <span className="shrink-0 font-normal text-faint">
                                  {t('providers.plugins.version', { version: item.version })}
                                </span>
                              )}
                              {group === 'official' && <OriginBadge origin="official" />}
                              {current !== undefined && (
                                <SmallTag>
                                  {update
                                    ? t('providers.catalog.update')
                                    : t('providers.catalog.installed')}
                                </SmallTag>
                              )}
                            </span>
                            <PluginMeta author={item.author} homepage={item.homepage} />
                            {item.description && (
                              <span className="block truncate text-[11.5px] text-muted">
                                {item.description}
                              </span>
                            )}
                          </span>
                          <Button
                            size="sm"
                            disabled={opening !== undefined}
                            aria-label={t('providers.catalog.details', { name: item.name })}
                            onClick={() => void show(item)}
                          >
                            {opening === item.id && <Spinner />}
                            {current === undefined
                              ? t('providers.catalog.view')
                              : update
                                ? t('providers.catalog.updateAction')
                                : t('providers.catalog.reinstall')}
                          </Button>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })}
        </div>
        <a
          href={OFFICIAL_CATALOG_PAGE}
          target="_blank"
          rel="noreferrer"
          className="mt-3 inline-flex w-fit items-center gap-1 text-note text-muted hover:text-fg [&_svg]:size-3"
        >
          {t('providers.catalog.source', {
            source: hostOf(state.status === 'ready' ? state.source : OFFICIAL_CATALOG_PAGE),
          })}
          <ExternalLink />
        </a>
      </DialogContent>
    </Dialog>
  )
}

/**
 * 供应商插件（ADR-0050）：列出已安装的插件与无法加载的文件；可以从官方目录或本地文件安装，
 * 两种方式都先预览其中的服务与地址，确认后才写入插件目录。
 */
function ProviderPlugins() {
  const { t } = useTranslation('settings')
  const errorText = useErrorText()
  const list = useSessionStore((s) => s.providerPlugins)
  const pick = useSessionStore((s) => s.pickProviderPlugin)
  const install = useSessionStore((s) => s.installProviderPlugin)
  const remove = useSessionStore((s) => s.removeProviderPlugin)
  const [preview, setPreview] = useState<PluginPreview>()
  const [failure, setFailure] = useState<ErrorInfo | undefined>()
  const plugins = list?.plugins ?? []
  const skipped = list?.skipped ?? []

  const choose = async () => {
    setFailure(undefined)
    const path = await pick()
    if (path === undefined) return
    const outcome = await install(path)
    if (!outcome.ok) {
      setFailure(outcome.error)
      return
    }
    setPreview({
      plugin: outcome.result.plugin,
      replaces: outcome.result.replaces,
      origin: 'file',
      install: async () => {
        const done = await install(path, true)
        return done.ok ? { ok: true } : done
      },
    })
  }

  return (
    <section aria-label={t('providers.plugins.title')} className="flex flex-col gap-1.5">
      <div className="flex items-center gap-1 px-1">
        <h3 className="text-[11.5px] font-medium text-muted">{t('providers.plugins.title')}</h3>
        <span className="flex-1" />
        <OfficialCatalog
          installed={plugins}
          onPreview={(next) => {
            setFailure(undefined)
            setPreview(next)
          }}
        />
        <Button variant="ghost" size="sm" className="h-7" onClick={() => void choose()}>
          <FileUp />
          {t('providers.plugins.install')}
        </Button>
      </div>
      <p className="px-1 text-note leading-relaxed text-muted">{t('providers.plugins.hint')}</p>
      {failure !== undefined && (
        <p
          role="alert"
          className="rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
        >
          {t('providers.plugins.installFailed', { reason: errorText(failure) })}
        </p>
      )}
      {(plugins.length > 0 || skipped.length > 0) && (
        <ul aria-label={t('providers.plugins.list')} className="flex flex-col gap-1">
          {plugins.map((plugin) => (
            <li
              key={plugin.id}
              className="flex items-center gap-2.5 rounded-[9px] bg-sunk px-2.5 py-1.5"
            >
              <PluginGlyph source={pluginIconSourceOf(plugin)} size={24} />
              <span className="min-w-0 flex-1">
                <span className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-fg">
                  <span className="truncate">{plugin.name}</span>
                  {plugin.version && (
                    <span className="shrink-0 font-normal text-faint">
                      {t('providers.plugins.version', { version: plugin.version })}
                    </span>
                  )}
                  <OriginBadge origin={plugin.origin} />
                </span>
                <PluginMeta author={plugin.author} homepage={plugin.homepage} />
                <span className="block truncate text-[11.5px] text-muted">
                  {t('providers.plugins.services', { count: plugin.templates.length })}
                  {plugin.description ? ` · ${plugin.description}` : ''}
                </span>
              </span>
              <RemovePlugin plugin={plugin} onConfirm={() => void remove(plugin.id)} />
            </li>
          ))}
          {skipped.map((item) => (
            <li
              key={item.file}
              className="flex items-center gap-2.5 rounded-[9px] bg-warn-soft px-2.5 py-1.5 text-note text-warn"
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1 truncate">
                {t('providers.plugins.skipped', {
                  file: item.file,
                  reason: errorText({ code: item.code }),
                })}
              </span>
            </li>
          ))}
        </ul>
      )}

      <PluginPreviewDialog
        preview={preview}
        onClose={() => setPreview(undefined)}
        onFailed={setFailure}
      />
    </section>
  )
}

/** 设置页「可添加」目录：三列格点、按类别分组、排除已配置的服务。 */
function AvailableCatalogSection({
  catalog,
  plugins,
  providers,
  onPick,
}: {
  readonly catalog: readonly ProviderTemplate[]
  readonly plugins: readonly ProviderPluginInfo[]
  readonly providers: readonly ProviderConfig[]
  readonly onPick: (choice: EditorLaunch) => void
}) {
  const { t } = useTranslation('settings')
  const [query, setQuery] = useState('')
  const groups = catalogGroups(catalog, query, providers)
  const pluginNames = new Map(plugins.map((plugin) => [plugin.id, plugin.name]))
  return (
    <section aria-label={t('providers.section.available')} className="mt-8 flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[13px] font-medium text-fg">{t('providers.section.available')}</h2>
        <span className="flex-1" />
        <div className="relative w-full min-w-[12rem] max-w-[220px]">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
          <input
            type="search"
            aria-label={t('providers.add.search')}
            placeholder={t('providers.add.search')}
            value={query}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => setQuery(event.target.value)}
            className={cn(inputClass, 'h-8 pl-8 text-[12.5px]')}
          />
        </div>
      </div>
      <div
        role="group"
        aria-label={t('providers.add.serviceList')}
        className="flex flex-col gap-4"
      >
        {groups.map((group) => (
          <div key={group.category} className="flex flex-col gap-1.5">
            <h3 className="px-0.5 text-[11.5px] font-medium text-muted">
              {t(`providers.category.${group.category}`)}
            </h3>
            <ul className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 lg:grid-cols-3">
              {group.templates.map((template) => (
                <ServiceTile
                  key={template.id}
                  template={template}
                  pluginName={
                    template.pluginId !== undefined
                      ? (pluginNames.get(template.pluginId) ?? template.pluginId)
                      : undefined
                  }
                  onPick={() =>
                    onPick({
                      kind: template.kind,
                      template: template.id,
                    })
                  }
                />
              ))}
            </ul>
          </div>
        ))}
        {groups.length === 0 && (
          <p className="px-0.5 py-2 text-note text-muted">
            {query.trim() !== '' ? t('providers.add.noMatch') : t('providers.available.allAdded')}
          </p>
        )}
      </div>
    </section>
  )
}

function NumberField({
  label,
  value,
  onCommit,
}: {
  readonly label: string
  readonly value: number
  readonly onCommit: (value: number) => void
}) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const commit = () => {
    const next = Number(text)
    if (Number.isInteger(next) && next > 0) onCommit(next)
    else setText(String(value))
  }
  return (
    <Labeled label={label}>
      <input
        aria-label={label}
        inputMode="numeric"
        value={text}
        onChange={(event) => setText(event.target.value.replace(/[^\d]/g, ''))}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault()
            commit()
          }
        }}
        className={cn(inputClass, 'font-mono text-[12.5px]')}
      />
    </Labeled>
  )
}

function CapabilityRow({
  label,
  checked,
  onChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <div className="flex items-center justify-between gap-3 py-1.5">
      <span className="text-[12.5px] text-fg2">{label}</span>
      <Switch checked={checked} aria-label={label} onCheckedChange={onChange} />
    </div>
  )
}

/** 模型卡片：约 38px 的单行单元——开关、截断名称、右侧元信息与纯图标编辑。 */
function ModelCard({
  row,
  enabled,
  isDefault,
  onToggle,
  onEdit,
}: {
  readonly row: ModelRow
  readonly enabled: boolean
  readonly isDefault: boolean
  readonly onToggle: (enabled: boolean) => void
  readonly onEdit: () => void
}) {
  const { t } = useTranslation('settings')
  const configured = row.profile !== undefined
  const title = row.displayName && row.displayName !== row.id ? row.displayName : row.id
  const muted = !configured || !enabled
  return (
    <li
      className={cn(
        'flex h-[38px] min-w-0 items-center gap-2 rounded-[10px] bg-paper py-0 pr-1.5 pl-3 shadow-[inset_0_0_0_0.5px_var(--hair2)]',
        !configured && 'opacity-90',
      )}
    >
      <Switch
        checked={enabled}
        disabled={isDefault}
        title={isDefault ? t('providers.model.defaultHint') : undefined}
        aria-label={
          configured
            ? t('providers.model.enable', { name: title })
            : t('providers.model.add', { name: title })
        }
        onCheckedChange={onToggle}
        className={cn(isDefault && 'disabled:opacity-100')}
      />
      <span
        title={row.id}
        className={cn(
          'min-w-0 shrink truncate text-[13px] font-medium tracking-[-0.005em]',
          muted ? 'text-muted' : 'text-fg',
        )}
      >
        {title}
      </span>
      <span className="min-w-2 flex-1" aria-hidden="true" />
      <span className="flex shrink-0 items-center gap-1.5">
        {isDefault && <Tag tone="ok">{t('providers.default')}</Tag>}
        {row.profile?.supportsTools === false && (
          <span className="whitespace-nowrap text-[11px] text-muted">
            {t('providers.model.noTools')}
          </span>
        )}
        {row.contextWindow !== undefined && (
          <span className="whitespace-nowrap text-[11px] tabular text-muted">
            {formatTokens(row.contextWindow)}
          </span>
        )}
      </span>
      <IconButton
        label={t('providers.model.editAction', { name: title })}
        title={t('providers.model.edit')}
        size="icon-sm"
        className="text-muted hover:text-fg"
        onClick={onEdit}
      >
        <SquarePen />
      </IconButton>
    </li>
  )
}

/**
 * 模型参数弹窗：与供应商弹窗同密度，编辑已持久化的字段（显示名、上下文、输出上限、能力、默认）。
 * 改动先落在本地草稿，保存后才写回供应商草稿；取消或关闭时若有未保存改动会确认。
 */
function ModelEditDialog({
  model,
  isDefault,
  provisional = false,
  onSave,
  onCancel,
  onRemove,
}: {
  readonly model: ModelProfile
  readonly isDefault: boolean
  /** 从目录临时加入、尚未确认的模型：即使没改字段也允许保存以正式启用。 */
  readonly provisional?: boolean
  readonly onSave: (next: ModelProfile, makeDefault: boolean) => void
  readonly onCancel: () => void
  readonly onRemove: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation('common')
  const [draft, setDraft] = useState(model)
  const [makeDefault, setMakeDefault] = useState(isDefault)
  const [confirmClose, setConfirmClose] = useState(false)
  const changed = JSON.stringify(draft) !== JSON.stringify(model) || makeDefault !== isDefault
  /** 临时加入的模型即使没改字段也允许保存；放弃确认只看真实改动。 */
  const canSave = provisional || changed

  const patch = (next: Partial<ModelProfile>) => setDraft((current) => ({ ...current, ...next }))

  const requestClose = () => {
    if (changed) setConfirmClose(true)
    else onCancel()
  }

  const save = () => {
    const next = makeDefault && draft.enabled === false ? { ...draft, enabled: undefined } : draft
    onSave(next, makeDefault && !isDefault)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        layer="nested"
        className="flex w-[min(440px,calc(100vw-32px))] flex-col gap-0 overflow-hidden p-0"
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-hair px-5 pt-5 pb-3.5">
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-[16px]">
              {t('providers.model.editTitle')}
            </DialogTitle>
            <DialogDescription className="mt-0.5 truncate font-mono text-note text-muted [font-variant-ligatures:none]">
              {model.id}
            </DialogDescription>
          </div>
          <IconButton label={tc('action.close')} size="icon-sm" onClick={requestClose}>
            <X />
          </IconButton>
        </header>

        <div className="flex flex-col gap-3.5 px-5 py-4">
          <Labeled label={t('providers.model.displayName')}>
            <input
              aria-label={t('providers.model.displayName')}
              value={draft.displayName ?? ''}
              placeholder={model.id}
              onChange={(event) => patch({ displayName: event.target.value })}
              className={inputClass}
            />
          </Labeled>

          <div className="grid grid-cols-2 gap-2.5">
            <NumberField
              label={t('providers.model.contextLength')}
              value={draft.contextWindow}
              onCommit={(contextWindow) => patch({ contextWindow })}
            />
            <NumberField
              label={t('providers.model.maxOutput')}
              value={draft.maxOutputTokens}
              onCommit={(maxOutputTokens) => patch({ maxOutputTokens })}
            />
          </div>

          <div className="rounded-[10px] bg-paper px-3 py-1 shadow-[inset_0_0_0_0.5px_var(--hair2)]">
            <CapabilityRow
              label={t('providers.model.tools')}
              checked={draft.supportsTools}
              onChange={(supportsTools) => patch({ supportsTools })}
            />
            <CapabilityRow
              label={t('providers.model.parallel')}
              checked={draft.supportsParallelToolCalls}
              onChange={(supportsParallelToolCalls) => patch({ supportsParallelToolCalls })}
            />
            <CapabilityRow
              label={t('providers.model.reasoning')}
              checked={draft.supportsReasoning}
              onChange={(supportsReasoning) => patch({ supportsReasoning })}
            />
            {draft.supportsReasoning && (
              <div className="mt-1 border-t border-hair pt-2 pb-1.5">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[12.5px] text-fg2">
                    {t('providers.model.thinkingLevel')}
                  </span>
                  <SegmentedControl
                    label={t('providers.model.thinkingLevel')}
                    value={draft.thinkingLevel ?? 'high'}
                    options={[
                      { value: 'low', label: t('providers.model.thinkingLevel.low') },
                      { value: 'medium', label: t('providers.model.thinkingLevel.medium') },
                      { value: 'high', label: t('providers.model.thinkingLevel.high') },
                    ]}
                    onChange={(thinkingLevel) => patch({ thinkingLevel })}
                  />
                </div>
                <p className="mt-1 text-note text-faint">
                  {t('providers.model.thinkingLevel.hint')}
                </p>
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="ghost"
              disabled={makeDefault}
              onClick={() => setMakeDefault(true)}
              className="justify-start"
            >
              <Check />
              {makeDefault ? t('providers.model.isDefault') : t('providers.model.setDefault')}
            </Button>
            <span className="flex-1" />
            <IconButton
              label={t('providers.model.remove', { name: draft.displayName ?? draft.id })}
              size="icon-sm"
              disabled={isDefault || makeDefault}
              onClick={onRemove}
            >
              <Trash2 />
            </IconButton>
          </div>
          {(isDefault || makeDefault) && (
            <p className="-mt-2 text-note leading-relaxed text-muted">
              {t('providers.model.defaultHint')}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hair px-5 py-3">
          <Button onClick={requestClose}>{tc('action.cancel')}</Button>
          <Button variant="primary" disabled={!canSave} onClick={save}>
            {t('providers.save')}
          </Button>
        </footer>
      </DialogContent>

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent layer="stack" tone="danger" icon={<TriangleAlert />}>
          <DialogTitle>{t('providers.model.discard.title')}</DialogTitle>
          <DialogDescription>{t('providers.model.discard.description')}</DialogDescription>
          <DialogFooter>
            <DialogClose asChild>
              <Button>{t('providers.model.discard.keep')}</Button>
            </DialogClose>
            <Button variant="danger" onClick={onCancel}>
              {t('providers.model.discard.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Dialog>
  )
}

function ManualModel({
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
  const valid = id.trim() !== '' && Number.isInteger(contextValue) && contextValue > 0
  return (
    <div className="flex items-center gap-2">
      <input
        aria-label={t('providers.manual.id')}
        placeholder={t('providers.manual.id')}
        value={id}
        spellCheck={false}
        onChange={(e) => setId(e.target.value)}
        className={cn(inputClass, 'h-8 flex-1 font-mono text-[12.5px]')}
      />
      <input
        aria-label={t('providers.manual.context')}
        inputMode="numeric"
        value={context}
        onChange={(e) => setContext(e.target.value.replace(/[^\d]/g, ''))}
        className={cn(inputClass, 'h-8 w-24 font-mono text-[12.5px]')}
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

function CompatOptions({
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
          className={cn(selectClass, 'h-8 text-[13px]')}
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
          className={cn(selectClass, 'h-8 text-[13px]')}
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

function ProviderEditor({
  saved,
  initialDraft,
  providers,
  catalog,
  keyStatus,
  result,
  reuseCredentialRef,
  onResult,
  onSaved,
  onCancel,
}: {
  readonly saved: ProviderConfig | undefined
  readonly initialDraft: ProviderDraft
  readonly providers: readonly ProviderConfig[]
  /** 内置加插件的目录：用于查找模板（默认能力、建议模型、接入点）。 */
  readonly catalog: readonly ProviderTemplate[]
  readonly keyStatus: KeyStatus | undefined
  readonly result: TestSummary | undefined
  /** 添加同一服务的另一协议时沿用已有凭据引用。 */
  readonly reuseCredentialRef?: string | undefined
  readonly onResult: (result: TestSummary | undefined) => void
  readonly onSaved: (providerId: string | undefined) => void
  readonly onCancel: () => void
}) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const errorText = useErrorText()
  const settings = useSessionStore((s) => s.settings)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const saveCredential = useSessionStore((s) => s.saveCredential)
  const deleteCredential = useSessionStore((s) => s.deleteCredential)
  const testProvider = useSessionStore((s) => s.testProvider)
  const fetchModels = useSessionStore((s) => s.fetchModels)
  const credentialStatus = useSessionStore((s) => s.credentialStatus)
  const nameId = useId()
  const urlId = useId()

  const initial = useMemo(() => (saved ? draftOf(saved) : initialDraft), [saved, initialDraft])
  const [draft, setDraft] = useState<ProviderDraft>(initial)
  const [secret, setSecret] = useState<string | undefined>(undefined)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [testProgress, setTestProgress] = useState<
    { readonly done: number; readonly total: number } | undefined
  >()
  const [fetching, setFetching] = useState(false)
  const [fetchFailure, setFetchFailure] = useState<ErrorInfo | undefined>()
  const [manual, setManual] = useState(false)
  const [advanced, setAdvanced] = useState(false)
  const [search, setSearch] = useState('')
  /** 用户动过草稿（新建时用来判断关闭前要不要确认；自动拉取与建议的模型不算）。 */
  const [touched, setTouched] = useState(false)
  const [confirmClose, setConfirmClose] = useState(false)
  const [saveError, setSaveError] = useState<'key' | 'settings' | 'settingsKeyKept' | undefined>()
  const [editingModelId, setEditingModelId] = useState<string | undefined>()
  /** 编辑弹窗打开时若是刚从目录临时加入的模型，取消时应撤掉，不留下“已启用”。 */
  const [editingIsProvisional, setEditingIsProvisional] = useState(false)
  const [defaultModelId, setDefaultModelId] = useState<string | undefined>(() =>
    saved && settings?.defaultModel?.providerId === saved.id
      ? settings.defaultModel.modelId
      : undefined,
  )

  const [newKeyStatus, setNewKeyStatus] = useState<KeyStatus | undefined>()

  const problems = problemsOf(draft)
  const valid = Object.keys(problems).length === 0
  const typedSecret = secret?.trim() ? secret.trim() : undefined
  const savedDefault =
    saved && settings?.defaultModel?.providerId === saved.id
      ? settings.defaultModel.modelId
      : undefined
  /**
   * 拉取到的模型列表已经随下拉保存过（地址与接口格式没变），就不再算作未保存的改动：
   * 拉取只是刷新缓存，不该让“保存”按钮亮起来。
   */
  const catalogIsCache =
    saved !== undefined && saved.baseUrl === draft.baseUrl.trim() && saved.kind === draft.kind
  const withoutCachedCatalog = (value: ProviderDraft) => {
    if (!catalogIsCache) return value
    const { catalog: _catalog, ...rest } = value
    return rest
  }
  const dirty =
    saved === undefined ||
    JSON.stringify(withoutCachedCatalog(draft)) !== JSON.stringify(withoutCachedCatalog(initial)) ||
    typedSecret !== undefined ||
    defaultModelId !== savedDefault
  const unsaved = saved ? dirty : touched || typedSecret !== undefined
  const templates = templatesOf(draft.kind, catalog)
  const template = findTemplateIn(catalog, draft.template)
  const templateKinds = template ? supportedKinds(template) : []
  const id =
    saved?.id ??
    (template
      ? uniqueProviderId(defaultProviderIdForKind(template, draft.kind), providers)
      : uniqueProviderId(draft.template ?? slugId(draft.displayName), providers))
  const keyReady =
    template?.requiresKey === false ||
    typedSecret !== undefined ||
    (saved ? keyStatus : newKeyStatus)?.configured === true ||
    (reuseCredentialRef !== undefined && typedSecret === undefined)
  useEffect(() => {
    if (saved) return
    let cancelled = false
    const timer = setTimeout(() => {
      void credentialStatus(id).then((status) => {
        if (!cancelled) setNewKeyStatus(status)
      })
    }, 300)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [saved, id, credentialStatus])
  /** 已知目录服务：主表只贴 Key；名称与 Base URL 放进高级区。自定义协议走完整表单。 */
  const keyOnly = template !== undefined
  const region = template ? regionOf(template, draft.baseUrl.trim()) : undefined
  const keysUrl = template ? keysUrlFor(template, draft.baseUrl.trim()) : undefined
  /** 新建且没有预置模型（含自定义协议）：填入 Key（本机服务不用）后自动拉取模型列表。 */
  const autoFetch = !saved && (template?.models.length ?? 0) === 0
  const enabledCount = draft.models.filter((model) => model.enabled !== false).length
  const rows = modelRowsOf(draft.models, draft.catalog)
  const filteredRows = rows.filter((row) => {
    const query = search.trim().toLowerCase()
    if (!query) return true
    return (
      row.id.toLowerCase().includes(query) || (row.displayName ?? '').toLowerCase().includes(query)
    )
  })
  const update = (patch: Partial<ProviderDraft>) => {
    setDraft((d) => ({ ...d, ...patch }))
    setTouched(true)
    setSaveError(undefined)
    onResult(undefined)
  }

  const requestClose = () => {
    if (busy) return
    if (unsaved) setConfirmClose(true)
    else onCancel()
  }

  /** 兼容预设：只套用兼容参数，不改地址、名称和已有模型。 */
  const applyCompatPreset = (templateId: string | undefined) => {
    const next = findTemplateIn(catalog, templateId)
    update({
      template: next?.id,
      compat: next?.compat ? { ...next.compat } : undefined,
    })
  }

  const config = (): ProviderConfig => configOf(draft, id, saved?.credentialRef ?? id)

  /** 逐个测试给出的模型，每次并发 4 个。 */
  const runTests = async (modelIds: readonly string[]) => {
    if (modelIds.length === 0) return
    setTesting(true)
    setTestProgress({ done: 0, total: modelIds.length })
    const outcomes: TestOutcome[] = []
    // 每次并发 4 个，避免一次向提供方发太多请求。
    for (let start = 0; start < modelIds.length; start += 4) {
      const batch = modelIds.slice(start, start + 4)
      const tested = await Promise.all(
        batch.map(async (modelId) => ({
          modelId,
          result: await testProvider(config(), modelId, typedSecret),
        })),
      )
      for (const outcome of tested) {
        if (outcome.result) outcomes.push({ modelId: outcome.modelId, result: outcome.result })
      }
      setTestProgress({
        done: Math.min(start + batch.length, modelIds.length),
        total: modelIds.length,
      })
    }
    setTesting(false)
    setTestProgress(undefined)
    onResult(outcomes.length > 0 ? outcomes : undefined)
  }

  const testOne = async () => {
    let target = testTargetOf(draft.models, defaultModelId)
    if (target === undefined && autoFetch && keyReady && valid && template) {
      const next = await fetchModels(config(), typedSecret)
      if (next?.ok && next.models.length > 0) {
        const ids = next.models.map((model) => model.id)
        const suggested = suggestedModelIds(template, ids)
        const picked = suggested.length > 0 ? suggested : [ids[0]!]
        const added = picked.flatMap((modelId) => {
          const remote = next.models.find((model) => model.id === modelId)
          return remote ? [profileFrom(remote, draft.template, catalog)] : []
        })
        setDraft((current) => ({ ...current, catalog: next.models, models: added }))
        target = testTargetOf(added, defaultModelId) ?? added[0]?.id
      }
    }
    if (target === undefined) target = testTargetOf(draft.models, defaultModelId)
    if (target !== undefined) void runTests([target])
  }

  const testAll = () => void runTests(enabledModelIdsOf(draft.models))

  const fetchList = async () => {
    setFetching(true)
    const next = await fetchModels(config(), typedSecret)
    setFetching(false)
    if (!next) return
    if (!next.ok) {
      setFetchFailure(next.error)
      setManual(true)
      return
    }
    setFetchFailure(undefined)
    setDraft((current) => {
      const withCatalog = { ...current, catalog: next.models }
      // 新建且还没有模型：启用模板建议的模型；本机服务没有建议时启用拉取到的前几个
      if (saved || current.models.length > 0 || !template) return withCatalog
      const ids = next.models.map((m) => m.id)
      const suggested = suggestedModelIds(template, ids)
      const picked =
        suggested.length > 0
          ? suggested
          : template.category === 'local'
            ? ids.slice(0, LOCAL_AUTO_ENABLE_LIMIT)
            : []
      const models = picked.flatMap((modelId) => {
        const remote = next.models.find((m) => m.id === modelId)
        return remote ? [profileFrom(remote, current.template, catalog)] : []
      })
      return { ...withCatalog, models }
    })
    // 已保存且地址没变的供应商：拉取结果立刻保存，下次打开不用重新拉取。
    if (saved && saved.baseUrl === draft.baseUrl.trim() && saved.kind === draft.kind) {
      void updateSettings({
        providers: providers.map((provider) =>
          provider.id === saved.id ? { ...provider, catalog: next.models } : provider,
        ),
      })
    }
  }

  const autoFetched = useRef<string | undefined>(undefined)
  const canAutoFetch =
    autoFetch &&
    !fetching &&
    draft.catalog === undefined &&
    problems.baseUrl === undefined &&
    (typedSecret !== undefined ||
      template?.requiresKey === false ||
      newKeyStatus?.configured === true)
  const autoFetchKey = `${draft.baseUrl.trim()}\u0000${typedSecret ?? ''}`
  useEffect(() => {
    if (!canAutoFetch || autoFetched.current === autoFetchKey) return
    // 粘贴 Key 后稍等再拉取，逐字输入时不会每个字都发请求
    const timer = setTimeout(
      () => {
        autoFetched.current = autoFetchKey
        void fetchList()
      },
      typedSecret === undefined ? 0 : 500,
    )
    return () => clearTimeout(timer)
    // fetchList 每次渲染都是新函数；触发条件只看这两个值
  }, [canAutoFetch, autoFetchKey])

  const remoteOf = (row: ModelRow): RemoteModel => ({
    id: row.id,
    ...(row.displayName ? { displayName: row.displayName } : {}),
    ...(row.contextWindow ? { contextWindow: row.contextWindow } : {}),
  })

  const addModels = (models: readonly RemoteModel[]) => {
    const have = new Set(draft.models.map((m) => m.id))
    const added = models
      .filter((m) => !have.has(m.id))
      .map((m) => profileFrom(m, draft.template, catalog))
    update({ models: [...draft.models, ...added] })
  }

  const setModel = (modelId: string, patch: Partial<ModelProfile>) =>
    update({ models: draft.models.map((m) => (m.id === modelId ? { ...m, ...patch } : m)) })

  /** 列表里的开关：打开就加入并启用，关掉就保留设置但不在模型选择中列出。 */
  const toggleRow = (row: ModelRow, enabled: boolean) => {
    if (enabled) {
      if (row.profile) setModel(row.id, { enabled: undefined })
      else addModels([remoteOf(row)])
    } else {
      setModel(row.id, { enabled: false })
    }
  }

  /** 打开模型参数弹窗；还没加入的模型先临时加入，保存才算正式启用，取消则撤掉。 */
  const openEdit = (row: ModelRow) => {
    if (!row.profile) {
      const profile = profileFrom(remoteOf(row), draft.template, catalog)
      update({ models: [...draft.models, profile] })
      setEditingIsProvisional(true)
    } else {
      setEditingIsProvisional(false)
    }
    setEditingModelId(row.id)
  }

  const closeEdit = () => {
    if (editingIsProvisional && editingModelId) {
      update({ models: draft.models.filter((model) => model.id !== editingModelId) })
    }
    setEditingIsProvisional(false)
    setEditingModelId(undefined)
  }

  const removeModel = (modelId: string) => {
    update({
      models: draft.models.filter((m) => m.id !== modelId),
      ...(draft.catalog ? { catalog: draft.catalog.filter((m) => m.id !== modelId) } : {}),
    })
    if (editingModelId === modelId) {
      setEditingIsProvisional(false)
      setEditingModelId(undefined)
    }
  }

  const editingModel = draft.models.find((model) => model.id === editingModelId)

  const save = async () => {
    const credentialRef =
      saved?.credentialRef ??
      (reuseCredentialRef && typedSecret === undefined
        ? reuseCredentialRef
        : credentialRefFor(saved, id, template, typedSecret !== undefined))
    const next = configOf(draft, id, credentialRef)
    const cleaned: ProviderConfig = {
      ...next,
      models: next.models.map(({ enabled, ...m }) => (enabled === false ? { ...m, enabled } : m)),
    }
    const list = saved
      ? providers.map((p) => (p.id === saved.id ? cleaned : p))
      : [...providers, cleaned]
    const firstEnabled = cleaned.models.find((m) => m.enabled !== false)
    const chosen =
      defaultModelId !== undefined
        ? { providerId: id, modelId: defaultModelId }
        : settings?.defaultModel === undefined && firstEnabled
          ? { providerId: id, modelId: firstEnabled.id }
          : undefined
    setBusy(true)
    setSaveError(undefined)
    // 先写 Key：写入失败就不改设置，不会出现“已保存但没有 Key”
    let wroteNewKey = false
    if (typedSecret && credentialRef) {
      const hadKey = (saved ? keyStatus : newKeyStatus)?.configured === true
      if (!(await saveCredential(credentialRef, typedSecret))) {
        setBusy(false)
        setSaveError('key')
        return
      }
      wroteNewKey = !hadKey
    }
    const result = await updateSettings({
      providers: list,
      ...(chosen ? { defaultModel: chosen } : {}),
    })
    if (!result) {
      // 设置没写进去：撤回刚写入的新 Key；替换掉的旧 Key 无法恢复，如实说明
      if (wroteNewKey && credentialRef) await deleteCredential(credentialRef)
      setBusy(false)
      setSaveError(typedSecret && !wroteNewKey ? 'settingsKeyKept' : 'settings')
      return
    }
    setBusy(false)
    onSaved(id)
  }

  const remove = async () => {
    if (!saved) return
    const remaining = providers.filter((p) => p.id !== saved.id)
    const clearsDefault = settings?.defaultModel?.providerId === saved.id
    const result = await updateSettings({
      providers: remaining,
      ...(clearsDefault ? { defaultModel: null } : {}),
    })
    if (result) onSaved(undefined)
  }

  return (
    <Dialog open onOpenChange={(open) => !open && requestClose()}>
      <DialogContent
        className="flex max-h-[calc(100dvh-48px)] w-[min(800px,calc(100vw-32px))] flex-col gap-0 overflow-hidden p-0"
        onOpenAutoFocus={(event) => {
          const input = (event.currentTarget as HTMLElement).querySelector<HTMLInputElement>(
            'input[data-autofocus]',
          )
          if (input && !input.disabled) {
            event.preventDefault()
            input.focus()
          }
        }}
      >
        <header className="flex shrink-0 items-start gap-3 border-b border-hair px-6 pt-5 pb-4">
          <Logo
            name={draft.displayName || '?'}
            kind={draft.kind}
            template={draft.template}
            source={template ? iconSourceOf(template) : undefined}
            size={36}
          />
          <div className="min-w-0 flex-1">
            <DialogTitle className="truncate text-[16px]">
              {saved ? t('providers.editProvider') : t('providers.new')}
            </DialogTitle>
            <p className="mt-0.5 text-note text-muted">
              {/* 官方模板用厂商名（DeepSeek / Kimi…）；自定义无模板用接口格式名 +「通用」。 */}
              {template?.displayName ?? t(`providers.kind.${draft.kind}.name`)} ·{' '}
              {template
                ? t(`providers.source.${sourceOf(draft, catalog)}`)
                : t('providers.source.generic')}
            </p>
          </div>
          {saved && <DeleteProvider name={saved.displayName} onConfirm={() => void remove()} />}
          <IconButton label={tc('action.close')} size="icon-sm" onClick={requestClose}>
            <X />
          </IconButton>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
          <section aria-label={t('providers.section.connection')} className="flex flex-col gap-2.5">
            <h3 className="text-[13px] font-medium text-fg">{t('providers.section.connection')}</h3>
            <div className="flex flex-col gap-3.5 rounded-[12px] bg-paper px-4 py-3.5 shadow-[inset_0_0_0_0.5px_var(--hair2)]">
              {/* 已知服务：主路径只贴 Key（区域等额外字段仍可留在主表）；自定义才展示名称与 Base URL。 */}
              <div className="flex flex-col gap-3">
                {!keyOnly && (
                  <Labeled label={t('providers.field.kind')}>
                    <SegmentedControl
                      label={t('providers.field.kind')}
                      value={draft.kind}
                      options={KINDS.map((kind) => ({
                        value: kind,
                        label: t(`providers.kind.${kind}.name`),
                      }))}
                      onChange={(kind) => {
                        update({ kind, catalog: undefined })
                        onResult(undefined)
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                {keyOnly && templateKinds.length > 1 && (
                  <Labeled label={t('providers.field.apiFormat')}>
                    <SegmentedControl
                      label={t('providers.field.apiFormat')}
                      value={draft.kind}
                      options={templateKinds.map((kind) => ({
                        value: kind,
                        label: t(`providers.kind.${kind}.name`),
                      }))}
                      onChange={(kind) => {
                        if (!template) return
                        const nextUrl = baseUrlForKind(template, kind, settings?.locale ?? '')
                        const nextCompat =
                          kind === 'openai' && template.compat
                            ? { ...template.compat }
                            : kind === template.kind && template.compat
                              ? { ...template.compat }
                              : undefined
                        update({
                          kind,
                          baseUrl: nextUrl,
                          compat: nextCompat,
                          catalog: undefined,
                          models: kind === template.kind ? template.models.map((m) => ({ ...m })) : [],
                        })
                        onResult(undefined)
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                {!keyOnly && (
                  <div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
                    <Labeled label={t('providers.field.name')} labelFor={nameId}>
                      <input
                        id={nameId}
                        className={inputClass}
                        value={draft.displayName}
                        aria-invalid={problems.displayName ? true : undefined}
                        onChange={(e) => update({ displayName: e.target.value })}
                      />
                    </Labeled>
                    <Labeled
                      label={t('providers.field.baseUrl')}
                      labelFor={urlId}
                      hint={
                        problems.baseUrl && draft.baseUrl.trim() !== '' ? (
                          <span className="text-danger">{t('providers.baseUrl.invalid')}</span>
                        ) : (
                          t(`providers.baseUrl.hint.${draft.kind}`)
                        )
                      }
                    >
                      <input
                        id={urlId}
                        className={cn(inputClass, 'font-mono text-[13px]')}
                        value={draft.baseUrl}
                        spellCheck={false}
                        placeholder={t('providers.baseUrl.placeholder')}
                        aria-invalid={
                          problems.baseUrl && draft.baseUrl.trim() !== '' ? true : undefined
                        }
                        onChange={(e) => update({ baseUrl: e.target.value, catalog: undefined })}
                      />
                    </Labeled>
                  </div>
                )}
                {template?.regions && (
                  <Labeled label={t('providers.field.region')} hint={t('providers.region.hint')}>
                    <SegmentedControl
                      label={t('providers.field.region')}
                      value={region?.id ?? ''}
                      options={template.regions.map((r) => ({
                        value: r.id,
                        label: t(`providers.region.${r.id}`),
                      }))}
                      onChange={(next) => {
                        const picked = template.regions?.find((r) => r.id === next)
                        if (picked) update({ baseUrl: picked.baseUrl, catalog: undefined })
                      }}
                      className="w-fit"
                    />
                  </Labeled>
                )}
                <KeyField
                  status={saved ? keyStatus : newKeyStatus}
                  secret={secret}
                  optional={template?.requiresKey === false}
                  keysUrl={keysUrl}
                  autoFocus={!saved && template !== undefined && template.requiresKey}
                  onSecret={(s) => {
                    setSecret(s)
                    setTouched(true)
                    setSaveError(undefined)
                    onResult(undefined)
                  }}
                />
              </div>
              {(keyReady || !keyOnly) && (
                <div className="border-t border-hair pt-3">
                  <TestBar
                    outcomes={result}
                    testing={testing}
                    progress={testProgress}
                    disabled={!valid || !keyReady || (enabledCount === 0 && !autoFetch)}
                    enabledCount={enabledCount}
                    onTest={() => void testOne()}
                    onTestAll={testAll}
                  />
                </div>
              )}
            </div>
          </section>

          <section aria-label={t('providers.field.models')} className="mt-6 flex flex-col">
            <div className="flex flex-wrap items-end justify-between gap-x-3 gap-y-2">
              <div className="min-w-0">
                <h3 className="text-[13px] font-medium text-fg">{t('providers.section.models')}</h3>
                <p className="mt-0.5 text-note text-muted tabular">
                  {search.trim() !== ''
                    ? t('providers.model.matched', { count: filteredRows.length })
                    : t('providers.model.enabledCount', {
                        enabled: enabledCount,
                        total: rows.length,
                      })}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="h-8"
                disabled={!valid || fetching}
                onClick={() => void fetchList()}
              >
                {fetching ? <Spinner /> : <RefreshCw />}
                {t('providers.fetch.button')}
              </Button>
            </div>

            <div className="relative mt-3">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-faint" />
              <input
                aria-label={t('providers.model.search')}
                placeholder={t('providers.model.search')}
                value={search}
                autoComplete="off"
                spellCheck={false}
                onChange={(event) => setSearch(event.target.value)}
                className={cn(inputClass, 'h-8 pl-8 text-[12.5px]')}
              />
            </div>

            {fetchFailure !== undefined && (
              <p
                role="alert"
                className="mt-2 rounded-[9px] bg-danger-soft px-3 py-1.5 text-note text-danger"
              >
                {t('providers.fetch.failed', { reason: errorText(fetchFailure) })}
              </p>
            )}

            {rows.length === 0 ? (
              <p className="mt-3 flex items-center justify-center gap-2 rounded-[12px] bg-sunk/70 px-4 py-10 text-center text-note text-muted">
                {fetching ? (
                  <>
                    <Spinner />
                    {t('providers.model.loading')}
                  </>
                ) : autoFetch && fetchFailure === undefined ? (
                  template?.requiresKey === false ? (
                    t('providers.model.emptyLocal')
                  ) : (
                    t('providers.model.emptyAuto')
                  )
                ) : (
                  t('providers.model.empty')
                )}
              </p>
            ) : filteredRows.length === 0 ? (
              <p className="mt-3 rounded-[12px] bg-sunk/70 px-4 py-10 text-center text-note text-muted">
                {t('providers.model.noMatch')}
              </p>
            ) : (
              <ul className="mt-3 grid max-h-[min(48vh,420px)] grid-cols-1 gap-2 overflow-y-auto sm:grid-cols-2">
                {filteredRows.map((row) => {
                  const configured = row.profile !== undefined
                  const enabled = configured && row.profile?.enabled !== false
                  const isDefault = row.id === defaultModelId
                  return (
                    <ModelCard
                      key={row.id}
                      row={row}
                      enabled={enabled}
                      isDefault={isDefault}
                      onToggle={(next) => toggleRow(row, next)}
                      onEdit={() => openEdit(row)}
                    />
                  )
                })}
              </ul>
            )}

            <div className="mt-2.5">
              {manual ? (
                <ManualModel
                  defaultContext={
                    (template?.modelDefaults ?? { contextWindow: 128_000 }).contextWindow
                  }
                  onAdd={(m) => addModels([m])}
                />
              ) : (
                <button
                  type="button"
                  onClick={() => setManual(true)}
                  className="inline-flex items-center gap-1 text-note text-muted transition-colors hover:text-fg"
                >
                  <Plus className="size-3" />
                  {t('providers.manual.button')}
                </button>
              )}
            </div>
          </section>

          <div className="mt-6 border-t border-hair pt-4">
            <button
              type="button"
              aria-expanded={advanced}
              onClick={() => setAdvanced((v) => !v)}
              className="flex items-center gap-2 text-[13px] text-muted hover:text-fg [&_svg]:size-3.5"
            >
              <ChevronRight className={cn('transition-transform', advanced && 'rotate-90')} />
              {t('providers.advanced.title')}
            </button>
            {advanced && (
              <div className="mt-3 flex flex-col gap-3">
                {keyOnly && (
                  <>
                    <Labeled label={t('providers.field.name')} labelFor={nameId}>
                      <input
                        id={nameId}
                        className={inputClass}
                        value={draft.displayName}
                        aria-invalid={problems.displayName ? true : undefined}
                        onChange={(e) => update({ displayName: e.target.value })}
                      />
                    </Labeled>
                    <Labeled
                      label={t('providers.field.baseUrl')}
                      labelFor={urlId}
                      hint={
                        problems.baseUrl && draft.baseUrl.trim() !== '' ? (
                          <span className="text-danger">{t('providers.baseUrl.invalid')}</span>
                        ) : (
                          t(`providers.baseUrl.hint.${draft.kind}`)
                        )
                      }
                    >
                      <input
                        id={urlId}
                        className={cn(inputClass, 'font-mono text-[13px]')}
                        value={draft.baseUrl}
                        spellCheck={false}
                        placeholder={t('providers.baseUrl.placeholder')}
                        aria-invalid={
                          problems.baseUrl && draft.baseUrl.trim() !== '' ? true : undefined
                        }
                        onChange={(e) => update({ baseUrl: e.target.value, catalog: undefined })}
                      />
                    </Labeled>
                  </>
                )}
                {draft.kind === 'openai' ? (
                  <div className="flex flex-col gap-3">
                    <Labeled
                      label={t('providers.compat.preset')}
                      hint={t('providers.compat.presetHint')}
                      className="max-w-72"
                    >
                      <select
                        aria-label={t('providers.compat.preset')}
                        className={selectClass}
                        value={template ? template.id : ''}
                        onChange={(e) => applyCompatPreset(e.target.value || undefined)}
                      >
                        <option value="">{t('providers.compat.auto')}</option>
                        {templates.map((tpl) => (
                          <option key={tpl.id} value={tpl.id}>
                            {tpl.displayName}
                          </option>
                        ))}
                      </select>
                    </Labeled>
                    <CompatOptions
                      compat={draft.compat}
                      onChange={(compat) => update({ compat })}
                    />
                  </div>
                ) : (
                  !keyOnly && <p className="text-note text-muted">{t('providers.advanced.none')}</p>
                )}
              </div>
            )}
          </div>
        </div>

        <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-hair px-6 py-3">
          {saveError !== undefined && (
            <p role="alert" className="mr-auto min-w-0 text-note text-danger">
              {t(`providers.saveError.${saveError}`)}
            </p>
          )}
          <Button disabled={busy} onClick={requestClose}>
            {tc('action.cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !valid || !dirty} onClick={() => void save()}>
            {busy && <Spinner />}
            {t('providers.save')}
          </Button>
        </footer>
      </DialogContent>

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent layer="nested" tone="danger" icon={<TriangleAlert />}>
          <DialogTitle>{t('providers.discard.title')}</DialogTitle>
          <DialogDescription>
            {typedSecret !== undefined
              ? t('providers.discard.descriptionKey')
              : t('providers.discard.description')}
          </DialogDescription>
          <DialogFooter>
            <DialogClose asChild>
              <Button>{t('providers.discard.keep')}</Button>
            </DialogClose>
            <Button variant="danger" onClick={onCancel}>
              {t('providers.discard.confirm')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {editingModel && (
        <ModelEditDialog
          key={editingModel.id}
          model={editingModel}
          isDefault={editingModel.id === defaultModelId}
          provisional={editingIsProvisional}
          onSave={(next, makeDefault) => {
            const modelId = editingModel.id
            const savedModel = makeDefault ? { ...next, enabled: undefined } : next
            update({
              models: draft.models.map((model) => (model.id === modelId ? savedModel : model)),
            })
            if (makeDefault) setDefaultModelId(modelId)
            setEditingIsProvisional(false)
            setEditingModelId(undefined)
          }}
          onCancel={closeEdit}
          onRemove={() => removeModel(editingModel.id)}
        />
      )}
    </Dialog>
  )
}

export function ProvidersSettings() {
  const { t, i18n } = useTranslation('settings')
  const settings = useSessionStore((s) => s.settings)
  const loadSettings = useSessionStore((s) => s.loadSettings)
  const providerPlugins = useSessionStore((s) => s.providerPlugins)
  const loadProviderPlugins = useSessionStore((s) => s.loadProviderPlugins)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const credentialStatus = useSessionStore((s) => s.credentialStatus)
  const providers = settings?.providers ?? []
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [editor, setEditor] = useState<
    | {
        readonly saved: ProviderConfig | undefined
        readonly draft: ProviderDraft
        readonly reuseCredentialRef?: string | undefined
      }
    | undefined
  >()
  const [results, setResults] = useState<Readonly<Record<string, TestSummary>>>({})
  const [keys, setKeys] = useState<Readonly<Record<string, KeyStatus>>>({})
  const [keysVersion, setKeysVersion] = useState(0)

  useEffect(() => {
    if (!settings) void loadSettings()
  }, [settings, loadSettings])

  useEffect(() => {
    void loadProviderPlugins()
  }, [loadProviderPlugins])
  const plugins = useMemo(() => providerPlugins?.plugins ?? [], [providerPlugins])
  const catalog = useMemo(() => catalogOf(plugins), [plugins])

  const refList = providers
    .flatMap((p) => (p.credentialRef ? [p.credentialRef] : []))
    .join('\u0000')
  useEffect(() => {
    let cancelled = false
    // P2-4：N 个供应商的状态并发拉取、随到随渲染，不再串行等待最慢的一个。
    setKeys({})
    for (const ref of refList === '' ? [] : refList.split('\u0000')) {
      void credentialStatus(ref).then((status) => {
        if (!cancelled && status) setKeys((current) => ({ ...current, [ref]: status }))
      })
    }
    return () => {
      cancelled = true
    }
  }, [refList, credentialStatus, keysVersion])

  const resultKey = editor?.saved?.id ?? (editor ? '\u0000new' : undefined)

  const openCatalog = (choice: EditorLaunch) => {
    const template = findTemplateIn(catalog, choice.template)
    const draft = template
      ? newDraftForTemplate(template, providers, i18n.language, choice.kind)
      : genericDraftFor(choice.kind, t('providers.add.genericName'), providers)
  setEditor({
      saved: undefined,
      draft,
      ...(choice.reuseCredentialRef ? { reuseCredentialRef: choice.reuseCredentialRef } : {}),
    })
  }

  const openCustom = () =>
    setEditor({
      saved: undefined,
      draft: genericDraftFor('openai', t('providers.add.genericName'), providers),
    })

  const openAddProtocol = (template: ProviderTemplate, kind: ProviderKind) => {
    const sibling = providers.find((provider) => provider.template === template.id)
    setEditor({
      saved: undefined,
      draft: newDraftForTemplate(template, providers, i18n.language, kind),
      reuseCredentialRef: sibling?.credentialRef,
    })
  }

  const openEdit = (provider: ProviderConfig) =>
    setEditor({ saved: provider, draft: draftOf(provider) })

  const removeProvider = async (provider: ProviderConfig) => {
    const remaining = providers.filter((p) => p.id !== provider.id)
    const clearsDefault = settings?.defaultModel?.providerId === provider.id
    await updateSettings({
      providers: remaining,
      ...(clearsDefault ? { defaultModel: null } : {}),
    })
  }

  return (
    <>
      <SettingsHeader
        icon={<Cpu />}
        title={t('section.providers.title')}
        description={t('section.providers.description')}
      />

      <section aria-label={t('providers.section.added')} className="flex flex-col gap-2">
        <h2 className="text-[13px] font-medium text-fg">{t('providers.section.added')}</h2>
        {providers.length === 0 ? (
          <p className="rounded-card bg-sunk/60 px-4 py-6 text-note text-muted">
            {t('providers.empty')}
          </p>
        ) : (
          <ul aria-label={t('providers.list')} className="flex flex-col gap-2">
            {providers.map((provider) => {
              const found = findTemplateIn(catalog, provider.template)
              return (
                <ProviderCard
                  key={provider.id}
                  provider={provider}
                  template={found}
                  iconSource={found ? iconSourceOf(found) : undefined}
                  providers={providers}
                  isDefault={settings?.defaultModel?.providerId === provider.id}
                  keyStatus={
                    provider.credentialRef ? keys[provider.credentialRef] : undefined
                  }
                  result={results[provider.id]}
                  onEdit={() => openEdit(provider)}
                  onDelete={() => void removeProvider(provider)}
                  onAddProtocol={openAddProtocol}
                />
              )
            })}
          </ul>
        )}
      </section>

      <AvailableCatalogSection
        catalog={catalog}
        plugins={plugins}
        providers={providers}
        onPick={openCatalog}
      />

      <footer className="mt-8 flex flex-wrap items-center gap-2 border-t border-hair pt-4">
        <Button variant="ghost" size="sm" onClick={openCustom}>
          <Plus />
          {t('providers.custom')}
        </Button>
        <span className="flex-1" />
        <Button
          variant="ghost"
          size="sm"
          className="text-muted"
          onClick={() => setPluginsOpen((v) => !v)}
        >
          <Puzzle />
          {t('providers.plugins.footer')}
        </Button>
      </footer>
      {pluginsOpen && (
        <div className="mt-3 border-t border-hair pt-4">
          <ProviderPlugins />
        </div>
      )}

      {editor && (
        <ProviderEditor
          key={editor.saved?.id ?? '\u0000new'}
          saved={editor.saved}
          initialDraft={editor.draft}
          providers={providers}
          catalog={catalog}
          reuseCredentialRef={editor.reuseCredentialRef}
          keyStatus={
            editor.saved?.credentialRef
              ? keys[editor.saved.credentialRef]
              : editor.reuseCredentialRef
                ? keys[editor.reuseCredentialRef]
                : undefined
          }
          result={resultKey ? results[resultKey] : undefined}
          onResult={(result) =>
            setResults((all) => {
              const next = { ...all }
              if (!resultKey) return all
              if (result) next[resultKey] = result
              else delete next[resultKey]
              return next
            })
          }
          onSaved={(providerId) => {
            setResults((all) => {
              const pending = all['\u0000new']
              if (!pending || !providerId) return all
              const { ['\u0000new']: _, ...rest } = all
              return { ...rest, [providerId]: pending }
            })
            setEditor(undefined)
            setKeysVersion((v) => v + 1)
          }}
          onCancel={() => setEditor(undefined)}
        />
      )}
    </>
  )
}
