/**
 * 官方插件目录市场对话框：四种类型的插件市场共用页脚、双源切换与列表分组。
 */
import type { ErrorInfo, OfficialCatalogListMeta, OfficialCatalogOrigin } from '@cairn/protocol'
import { ExternalLink, FileUp, Info, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { useErrorText } from '../settings/providers/shared.js'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
  SearchInput,
  SegmentedControl,
  Spinner,
} from '../ui/index.js'
import {
  officialCatalogRepoPage,
  OFFICIAL_CATALOG_REPO,
  readOfficialCatalogPin,
  writeOfficialCatalogPin,
} from './official-catalog.js'

export type CatalogListLoaded<TItem> = OfficialCatalogListMeta & {
  readonly plugins: readonly TItem[]
}

export interface PluginCatalogMarketLabels {
  readonly loading: string
  readonly empty: string
  readonly failed: string
  readonly failedBoth: string
  readonly fallbackGithub: string
  readonly fallbackGitee: string
  readonly retry: string
  readonly previewFailed: string
  readonly groupOfficial: string
  readonly groupThirdParty: string
  readonly thirdPartyHint: string
  readonly officialCatalog: string
  readonly installFromFile: string
  readonly searchPlaceholder?: string
  readonly openRepo?: string
}

type MarketState<TItem> =
  | { readonly status: 'loading' }
  | { readonly status: 'failed'; readonly error: ErrorInfo; readonly bothFailed: boolean }
  | {
      readonly status: 'ready'
      readonly origin: OfficialCatalogOrigin
      readonly fallbackFrom?: OfficialCatalogOrigin
      readonly pinned: boolean
      readonly source: string
      readonly plugins: readonly TItem[]
    }

export function PluginCatalogMarket<
  TItem extends { readonly id: string; readonly source: 'official' | 'third-party' },
>({
  trigger,
  title,
  description,
  labels,
  showSearch = true,
  loadCatalog,
  filterItems,
  renderRow,
  onItemAction,
  footerStart,
  onDialogError,
  topAlert,
  afterList,
  dialogClassName,
}: {
  readonly trigger: ReactNode
  readonly title: string
  readonly description: string
  readonly labels: PluginCatalogMarketLabels
  readonly showSearch?: boolean
  readonly loadCatalog: (pin: OfficialCatalogOrigin | undefined) => Promise<
    | {
        readonly ok: true
        readonly result: OfficialCatalogListMeta & { readonly plugins: readonly TItem[] }
      }
    | { readonly ok: false; readonly error: ErrorInfo }
  >
  readonly filterItems: (items: readonly TItem[], query: string) => TItem[]
  readonly renderRow: (
    item: TItem,
    ctx: { readonly busy: boolean; readonly onAction: () => void },
  ) => ReactNode
  readonly onItemAction: (item: TItem) => Promise<void>
  readonly footerStart?: ReactNode
  readonly onDialogError?: (error: ErrorInfo | undefined) => void
  readonly topAlert?: ReactNode
  /** 目录列表下方追加内容（例如仅本地安装的插件）。仅在目录加载成功时渲染。 */
  readonly afterList?: (catalogIds: ReadonlySet<string>) => ReactNode
  readonly dialogClassName?: string
}) {
  const { t: tc } = useTranslation()
  const errorText = useErrorText()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [origin, setOrigin] = useState<OfficialCatalogOrigin>(
    () => readOfficialCatalogPin() ?? 'github',
  )
  const [state, setState] = useState<MarketState<TItem>>({ status: 'loading' })
  const [opening, setOpening] = useState(false)

  const refresh = async (pin?: OfficialCatalogOrigin) => {
    setState({ status: 'loading' })
    onDialogError?.(undefined)
    const effectivePin = pin ?? readOfficialCatalogPin() ?? undefined
    const outcome = await loadCatalog(effectivePin)
    if (!outcome.ok) {
      const bothFailed = outcome.error.params?.bothFailed === true
      setState({ status: 'failed', error: outcome.error, bothFailed })
      return
    }
    const { result } = outcome
    setOrigin(result.origin)
    setState({
      status: 'ready',
      origin: result.origin,
      source: result.source,
      pinned: result.pinned,
      ...(result.fallbackFrom === undefined ? {} : { fallbackFrom: result.fallbackFrom }),
      plugins: result.plugins,
    })
  }

  const pinOrigin = (next: OfficialCatalogOrigin) => {
    writeOfficialCatalogPin(next)
    setOrigin(next)
    void refresh(next)
  }

  const visible = useMemo(() => {
    if (state.status !== 'ready') return []
    return filterItems(state.plugins, query)
  }, [filterItems, query, state])

  const runRow = async (item: TItem, action: () => Promise<void>) => {
    setOpening(true)
    try {
      await action()
    } finally {
      setOpening(false)
    }
  }

  const fallbackNote =
    state.status === 'ready' && state.fallbackFrom
      ? state.fallbackFrom === 'github'
        ? labels.fallbackGithub
        : labels.fallbackGitee
      : undefined

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) {
          setOrigin(readOfficialCatalogPin() ?? 'github')
          void refresh()
        } else setQuery('')
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className={
          dialogClassName ??
          'flex max-h-[calc(100dvh-64px)] w-[min(560px,calc(100vw-32px))] flex-col'
        }
      >
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{description}</DialogDescription>
        {fallbackNote && (
          <p className="mt-2 flex items-start gap-1.5 text-note text-muted">
            <Info className="mt-0.5 size-3.5 shrink-0" />
            <span>{fallbackNote}</span>
          </p>
        )}
        {topAlert}
        {showSearch && labels.searchPlaceholder && (
          <SearchInput
            className="mt-3"
            value={query}
            onValueChange={setQuery}
            label={labels.searchPlaceholder}
            placeholder={labels.searchPlaceholder}
            inputClassName="h-8 rounded-item bg-raise pr-2.5 text-[13px] shadow-hair2"
          />
        )}
        <div className="mt-3 flex min-h-24 flex-col gap-1.5 overflow-y-auto">
          {state.status === 'loading' && (
            <p className="flex items-center gap-2 px-1 py-6 text-note text-muted">
              <Spinner />
              {labels.loading}
            </p>
          )}
          {state.status === 'failed' && (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-[9px] bg-danger-soft px-2.5 py-2 text-note text-danger"
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span className="min-w-0 flex-1">
                {state.bothFailed
                  ? labels.failedBoth
                  : labels.failed.replace('{{reason}}', errorText(state.error))}
              </span>
              <Button
                size="sm"
                variant="ghost"
                className="h-7"
                onClick={() => void refresh(origin)}
              >
                <RefreshCw />
                {labels.retry}
              </Button>
            </div>
          )}
          {state.status === 'ready' && visible.length === 0 && (
            <p className="px-1 py-6 text-note text-muted">{labels.empty}</p>
          )}
          {state.status === 'ready' &&
            (['official', 'third-party'] as const).map((group) => {
              const items = visible.filter((item) => item.source === group)
              if (items.length === 0) return null
              const heading = group === 'official' ? labels.groupOfficial : labels.groupThirdParty
              return (
                <section key={group} aria-label={heading} className="flex flex-col gap-1">
                  <h3 className="flex items-center gap-1.5 px-1 pt-1 text-[11.5px] font-medium text-muted">
                    {group === 'official' && <ShieldCheck className="size-3.5 text-ok" />}
                    {heading}
                  </h3>
                  {group === 'third-party' && (
                    <p className="px-1 text-note leading-relaxed text-muted">
                      {labels.thirdPartyHint}
                    </p>
                  )}
                  <ul className="flex flex-col gap-1">
                    {items.map((item) => (
                      <li key={item.id}>
                        {renderRow(item, {
                          busy: opening,
                          onAction: () => void runRow(item, () => onItemAction(item)),
                        })}
                      </li>
                    ))}
                  </ul>
                </section>
              )
            })}
          {state.status === 'ready' && afterList?.(new Set(state.plugins.map((item) => item.id)))}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-hair pt-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {footerStart ?? (
              <Button variant="ghost" size="sm" className="h-7" disabled>
                <FileUp />
                {labels.installFromFile}
              </Button>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-note text-muted">{labels.officialCatalog}</span>
            <SegmentedControl
              value={state.status === 'ready' ? state.origin : origin}
              onChange={(value) => pinOrigin(value)}
              label={labels.officialCatalog}
              options={(['github', 'gitee'] as const).map((value) => ({
                value,
                label: OFFICIAL_CATALOG_REPO[value].label,
              }))}
            />
            <a
              href={officialCatalogRepoPage(state.status === 'ready' ? state.origin : origin)}
              target="_blank"
              rel="noreferrer"
              className="inline-flex size-7 items-center justify-center rounded-item text-muted hover:bg-hover hover:text-fg [&_svg]:size-3.5"
              aria-label={labels.openRepo ?? tc('action.openExternal')}
            >
              <ExternalLink />
            </a>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  )
}
