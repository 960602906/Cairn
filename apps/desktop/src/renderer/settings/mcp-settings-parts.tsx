/** MCP 列表卡片与工具行（M11-06 从 McpSettings.tsx 拆出）。 */
import { ChevronRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type {
  McpAuthKind,
  McpServerDetail,
  McpServerInput,
  McpServerKind,
  McpServerSummary,
  McpToolSummary,
  PermissionEffect,
  ToolCategory,
} from '@cairn/protocol'
import { Checkbox, cn, IconButton, Switch } from '../ui/index.js'
import { SettingsCard, selectClass } from './Field.js'

export const CATEGORIES: readonly ToolCategory[] = ['read', 'write', 'execute', 'network']
export const EFFECTS: readonly PermissionEffect[] = ['allow', 'ask', 'deny']
export const AUTH_KINDS: readonly McpAuthKind[] = ['none', 'bearer', 'header']

export interface EnvDraft {
  readonly name: string
  readonly value: string
  readonly configured: boolean
}

export interface FormState {
  readonly serverId?: string
  readonly name: string
  readonly kind: McpServerKind
  readonly command: string
  readonly args: string
  readonly cwd: string
  readonly env: readonly EnvDraft[]
  readonly url: string
  readonly auth: McpAuthKind
  readonly headerName: string
  readonly token: string
  readonly clearToken: boolean
  readonly tokenConfigured: boolean
  readonly enabled: boolean
}

export const emptyForm = (): FormState => ({
  name: '',
  kind: 'stdio',
  command: '',
  args: '',
  cwd: '',
  env: [],
  url: '',
  auth: 'none',
  headerName: '',
  token: '',
  clearToken: false,
  tokenConfigured: false,
  enabled: true,
})

export const formOf = (detail: McpServerDetail): FormState => ({
  serverId: detail.serverId,
  name: detail.name,
  kind: detail.kind,
  command: detail.command ?? '',
  args: (detail.args ?? []).join('\n'),
  cwd: detail.cwd ?? '',
  env: detail.env.map((entry) => ({ ...entry, value: '' })),
  url: detail.url ?? '',
  auth: detail.auth,
  headerName: detail.headerName ?? '',
  token: '',
  clearToken: false,
  tokenConfigured: detail.tokenConfigured,
  enabled: detail.enabled,
})

export function inputOf(form: FormState): McpServerInput {
  const env = form.env
    .filter((entry) => entry.name.trim() !== '')
    .map((entry) => ({
      name: entry.name.trim(),
      ...(entry.value === '' ? {} : { value: entry.value }),
    }))
  const base = {
    name: form.name.trim(),
    kind: form.kind,
    enabled: form.enabled,
    ...(env.length > 0 ? { env } : {}),
  }
  if (form.kind === 'stdio') {
    const args = form.args
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== '')
    return {
      ...base,
      command: form.command.trim(),
      ...(args.length > 0 ? { args } : {}),
      ...(form.cwd.trim() === '' ? {} : { cwd: form.cwd.trim() }),
    }
  }
  return {
    ...base,
    url: form.url.trim(),
    auth: form.auth,
    ...(form.auth === 'header' ? { headerName: form.headerName.trim() } : {}),
    ...(form.token === '' ? {} : { token: form.token }),
    ...(form.clearToken ? { clearToken: true } : {}),
  }
}

const statusClass = (status: McpServerSummary['status']) => {
  if (status === 'connected') return 'bg-ok-soft text-ok'
  if (status === 'error') return 'bg-danger-soft text-danger'
  if (status === 'connecting') return 'bg-warn-soft text-warn'
  return 'bg-sunk text-muted'
}

export function ServerCard({
  server,
  selectionMode = false,
  selected = false,
  onSelect,
  onOpen,
  onToggle,
}: {
  readonly server: McpServerSummary
  readonly selectionMode?: boolean
  readonly selected?: boolean
  readonly onSelect?: (selected: boolean) => void
  readonly onOpen: (serverId: string) => void
  readonly onToggle: (server: McpServerSummary, enabled: boolean) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <li>
      <SettingsCard
        aria-label={server.name}
        className={cn('cursor-pointer gap-2 px-4 py-3', selected && 'shadow-focus')}
        onClick={() => (selectionMode ? onSelect?.(!selected) : onOpen(server.serverId))}
      >
        <div className="flex min-w-0 items-center gap-3">
          {selectionMode && (
            <span className="flex" onClick={(event) => event.stopPropagation()}>
              <Checkbox
                checked={selected}
                aria-label={t('mcp.selectAria', { name: server.name })}
                onChange={(event) => onSelect?.(event.currentTarget.checked)}
              />
            </span>
          )}
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-1.5">
              <p className="truncate text-ui font-medium text-fg">{server.name}</p>
              <span className="shrink-0 rounded-full bg-sunk px-2 py-0.5 text-micro text-muted">
                {t(`mcp.kind.${server.kind}`)}
              </span>
              <span
                className={`shrink-0 rounded-full px-2 py-0.5 text-micro ${statusClass(server.status)}`}
              >
                {t(`mcp.status.${server.status}`)}
              </span>
            </div>
            <div className="mt-0.5 flex min-w-0 items-center gap-2 text-note">
              <span className="shrink-0 tabular text-faint">
                {t('mcp.summary', { count: server.toolCount })}
              </span>
              {server.error && (
                <span className="min-w-0 truncate text-danger">
                  {t('mcp.error', { code: server.error.code, message: server.error.message })}
                </span>
              )}
            </div>
          </div>
          {!selectionMode && (
            <div
              className="flex shrink-0 items-center gap-1.5"
              onClick={(event) => event.stopPropagation()}
            >
              <Switch
                checked={server.enabled}
                aria-label={t('mcp.enabledAria', { name: server.name })}
                title={t('mcp.enabled')}
                onCheckedChange={(enabled) => onToggle(server, enabled)}
              />
              <IconButton
                label={t('mcp.detailAria', { name: server.name })}
                size="icon-sm"
                onClick={() => onOpen(server.serverId)}
              >
                <ChevronRight />
              </IconButton>
            </div>
          )}
        </div>
      </SettingsCard>
    </li>
  )
}

export function ToolRow({
  tool,
  onChange,
}: {
  readonly tool: McpToolSummary
  readonly onChange: (patch: { category?: ToolCategory; effect?: PermissionEffect }) => void
}) {
  const { t } = useTranslation('settings')
  return (
    <li className="flex flex-col gap-3 rounded-card bg-raise px-4 py-3 shadow-hair2">
      <div className="min-w-0">
        <code className="block truncate font-mono text-note text-fg [font-variant-ligatures:none]">
          {tool.name}
        </code>
        {tool.description !== '' && <p className="mt-1 text-note text-muted">{tool.description}</p>}
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-2 whitespace-nowrap text-note text-muted">
          {t('mcp.tool.category')}
          <select
            className={`${selectClass} w-auto`}
            aria-label={t('mcp.tool.categoryAria', { name: tool.name })}
            value={tool.category}
            onChange={(event) => onChange({ category: event.target.value as ToolCategory })}
          >
            {CATEGORIES.map((category) => (
              <option key={category} value={category}>
                {t(`permissions.category.${category}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-2 whitespace-nowrap text-note text-muted">
          {t('mcp.tool.effect')}
          <select
            className={`${selectClass} w-auto`}
            aria-label={t('mcp.tool.effectAria', { name: tool.name })}
            value={tool.effect}
            onChange={(event) => onChange({ effect: event.target.value as PermissionEffect })}
          >
            {EFFECTS.map((effect) => (
              <option key={effect} value={effect}>
                {t(`permissions.effect.${effect}`)}
              </option>
            ))}
          </select>
        </label>
      </div>
    </li>
  )
}

export function McpToolLoadingCard({
  totalTools,
  mode,
  threshold,
  onChangeMode,
  onChangeThreshold,
}: {
  readonly totalTools: number
  readonly mode: 'auto' | 'eager' | 'lazy'
  readonly threshold: number
  readonly onChangeMode: (mode: 'auto' | 'eager' | 'lazy') => void
  readonly onChangeThreshold: (threshold: number) => void
}) {
  const { t } = useTranslation('settings')
  const lazyActive =
    totalTools > 0 && (mode === 'lazy' || (mode === 'auto' && totalTools > threshold))
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-card bg-raise px-4 py-3 shadow-hair2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-note font-medium text-fg">{t('mcp.loading.title')}</span>
          <span className="rounded bg-sunk px-2 py-0.5 text-caption text-muted">
            {lazyActive
              ? t('mcp.loading.statusLazy', { count: totalTools })
              : t('mcp.loading.statusEager', { count: totalTools })}
          </span>
        </div>
        <p className="mt-0.5 text-note text-muted">{t('mcp.loading.hint')}</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <select
          className={`${selectClass} w-auto`}
          aria-label={t('mcp.loading.modeAria')}
          value={mode}
          onChange={(event) => onChangeMode(event.target.value as 'auto' | 'eager' | 'lazy')}
        >
          <option value="auto">{t('mcp.loading.mode.auto')}</option>
          <option value="eager">{t('mcp.loading.mode.eager')}</option>
          <option value="lazy">{t('mcp.loading.mode.lazy')}</option>
        </select>
        {mode === 'auto' && (
          <label className="flex items-center gap-1.5 whitespace-nowrap text-note text-muted">
            {t('mcp.loading.threshold')}
            <input
              type="number"
              min={1}
              max={200}
              aria-label={t('mcp.loading.thresholdAria')}
              value={threshold}
              onChange={(event) => {
                const parsed = Number.parseInt(event.target.value, 10)
                if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 200) {
                  onChangeThreshold(parsed)
                }
              }}
              className="h-8 w-16 rounded-item border border-hair bg-surface px-2 text-note tabular text-fg"
            />
          </label>
        )}
      </div>
    </div>
  )
}
