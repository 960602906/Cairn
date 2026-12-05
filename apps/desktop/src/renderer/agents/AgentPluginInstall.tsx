/**
 * Agent 模板插件（ADR-0057）：从本地 JSON 文件安装，安装前预览。
 */
import type { PluginOrigin, AgentPluginInfo, ErrorInfo, LocalizedText } from '@cairn/protocol'
import { ExternalLink, FileUp, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { hostOf } from '../settings/providers-model.js'
import { useErrorText } from '../settings/providers/shared.js'
import { useSessionStore } from '../store-context.js'
import {
  Badge,
  Button,
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
  Spinner,
} from '../ui/index.js'
import { AgentAvatar } from './AgentAvatar.js'
import { localized } from './model.js'

interface AgentPluginPreview {
  readonly plugin: AgentPluginInfo
  readonly replaces: boolean
  readonly install: () => Promise<{ readonly ok: true } | { readonly ok: false; error: ErrorInfo }>
}

function agentDisplayName(name: LocalizedText, language: string, id: string): string {
  return localized(name, language, id)
}

/** Agent 来源标记：官方（绿色盾牌）、第三方与本地。 */
export function AgentOriginBadge({ source }: { readonly source: PluginOrigin }) {
  const { t } = useTranslation('agents')
  if (source === 'official') {
    return (
      <Badge tone="ok" size="xs" className="[&_svg]:size-3">
        <ShieldCheck />
        {t('source.official')}
      </Badge>
    )
  }
  return (
    <Badge tone="paper" size="xs">
      {t(source === 'third-party' ? 'source.thirdParty' : 'source.local')}
    </Badge>
  )
}

function AgentPluginPreviewDialog({
  preview,
  onClose,
  onFailed,
}: {
  readonly preview: AgentPluginPreview | undefined
  readonly onClose: () => void
  readonly onFailed: (error: ErrorInfo) => void
}) {
  const { t, i18n } = useTranslation('agents')
  const { t: tc } = useTranslation()
  const [busy, setBusy] = useState(false)

  const title = preview
    ? agentDisplayName(preview.plugin.displayName, i18n.language, preview.plugin.id)
    : ''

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
      <DialogContent icon={preview ? <AgentAvatar icon={preview.plugin.icon} size={32} /> : null}>
        <div className="flex items-center gap-2">
          <DialogTitle>{t('plugin.previewTitle', { name: title })}</DialogTitle>
          {preview && <AgentOriginBadge source={preview.plugin.origin} />}
        </div>
        <DialogDescription>
          {t('plugin.previewFromFile')} {t('plugin.previewDescription')}
        </DialogDescription>
        {preview && (preview.plugin.author || preview.plugin.homepage) && (
          <div className="mt-2 flex min-w-0 items-center gap-1.5 text-note text-muted">
            {preview.plugin.author && (
              <span className="truncate">
                {t('plugin.author', { author: preview.plugin.author })}
              </span>
            )}
            {preview.plugin.author && preview.plugin.homepage && <span aria-hidden>·</span>}
            {preview.plugin.homepage && (
              <a
                href={preview.plugin.homepage}
                target="_blank"
                rel="noreferrer"
                className="inline-flex min-w-0 items-center gap-0.5 text-accent underline-offset-2 hover:underline [&_svg]:size-3 [&_svg]:shrink-0"
              >
                <span className="truncate">{hostOf(preview.plugin.homepage)}</span>
                <ExternalLink />
              </a>
            )}
          </div>
        )}
        {preview && (
          <div className="mt-4 rounded-[9px] bg-sunk px-3 py-2.5">
            <p className="text-[13px] font-medium text-fg">{title}</p>
            {preview.plugin.description && (
              <p className="mt-1 line-clamp-4 text-[12px] leading-relaxed text-muted">
                {preview.plugin.description}
              </p>
            )}
          </div>
        )}
        {preview?.replaces && (
          <p className="mt-3 text-note text-warn">{t('plugin.previewReplaces')}</p>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button>{tc('action.cancel')}</Button>
          </DialogClose>
          <Button variant="primary" disabled={busy} onClick={() => void confirm()}>
            {busy && <Spinner />}
            {t('plugin.installConfirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** 「从文件安装…」入口：选择、校验、预览后再写入，成功后刷新 Agent 列表。 */
export function AgentInstallFromFile({ onInstalled }: { readonly onInstalled: () => void }) {
  const { t } = useTranslation('agents')
  const errorText = useErrorText()
  const pick = useSessionStore((s) => s.pickAgentPlugin)
  const install = useSessionStore((s) => s.installAgentPlugin)
  const [preview, setPreview] = useState<AgentPluginPreview>()
  const [failure, setFailure] = useState<ErrorInfo>()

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
      install: async () => {
        const done = await install(path, true)
        if (done.ok) onInstalled()
        return done.ok ? { ok: true } : done
      },
    })
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <Button variant="ghost" size="sm" className="h-8" onClick={() => void choose()}>
        <FileUp />
        {t('plugin.installFromFile')}
      </Button>
      {failure !== undefined && (
        <p
          role="alert"
          className="max-w-64 rounded-[9px] bg-danger-soft px-2.5 py-1.5 text-note text-danger"
        >
          {t('plugin.installFailed', { reason: errorText(failure) })}
        </p>
      )}
      <AgentPluginPreviewDialog
        preview={preview}
        onClose={() => setPreview(undefined)}
        onFailed={setFailure}
      />
    </div>
  )
}
