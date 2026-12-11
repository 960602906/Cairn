/**
 * 导出诊断信息（M11-08）：列出将包含的内容，确认后由主进程生成脱敏 zip。
 *
 * 内容清单固定；日志可取消。完成后提供「打开所在文件夹」与「去 GitHub 提交问题」。
 * 不在这里读取任何文件，也不上传任何东西。
 */
import { useState } from 'react'
import { FileArchive } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useSessionStore } from '../store-context.js'
import {
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from '../ui/index.js'

type ExportState =
  | { readonly kind: 'idle' }
  | { readonly kind: 'exporting' }
  | {
      readonly kind: 'done'
      readonly path?: string | undefined
      readonly bytes?: number | undefined
    }
  | { readonly kind: 'failed' }

const CONTENT_KEYS = [
  'about.diagnostics.contents.app',
  'about.diagnostics.contents.sandbox',
  'about.diagnostics.contents.settings',
  'about.diagnostics.contents.mcp',
  'about.diagnostics.contents.logs',
  'about.diagnostics.contents.runtime',
  'about.diagnostics.contents.storage',
] as const

export function DiagnosticsExportDialog({
  open,
  onOpenChange,
}: {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}) {
  const { t } = useTranslation('settings')
  const info = useSessionStore((s) => s.appInfo)
  const exportDiagnostics = useSessionStore((s) => s.exportDiagnostics)
  const revealDiagnostics = useSessionStore((s) => s.revealDiagnostics)
  const [includeLogs, setIncludeLogs] = useState(true)
  const [state, setState] = useState<ExportState>({ kind: 'idle' })

  const close = (next: boolean) => {
    if (!next) setState({ kind: 'idle' })
    onOpenChange(next)
  }

  const start = async () => {
    setState({ kind: 'exporting' })
    const result = await exportDiagnostics({ includeLogs })
    if (!result) {
      setState({ kind: 'failed' })
      return
    }
    if (result.cancelled) {
      setState({ kind: 'idle' })
      return
    }
    setState({ kind: 'done', path: result.path, bytes: result.bytes })
  }

  const issueUrl = (() => {
    const params = new URLSearchParams({ template: 'bug_report.yml' })
    if (info) {
      const title = `[Bug] ${info.version}`
      params.set('title', title)
      params.set('body', `Cairn: ${info.version}\n${info.channel} · ${info.commit}`)
    }
    return `https://github.com/960602906/Cairn/issues/new?${params.toString()}`
  })()

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent icon={<FileArchive />} className="w-[min(620px,calc(100vw-32px))]">
        <DialogTitle>{t('about.diagnostics.title')}</DialogTitle>
        <DialogDescription>{t('about.diagnostics.description')}</DialogDescription>
        {state.kind === 'done' ? (
          <div className="mt-4 space-y-3">
            <p className="text-ui leading-relaxed text-fg2" role="status">
              {t('about.diagnostics.done')}
            </p>
            {state.path && <p className="font-mono text-note break-all text-muted">{state.path}</p>}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" onClick={() => void revealDiagnostics()}>
                {t('about.diagnostics.reveal')}
              </Button>
              <a href={issueUrl} target="_blank" rel="noreferrer">
                <Button size="sm" variant="secondary">
                  {t('about.diagnostics.report')}
                </Button>
              </a>
            </div>
          </div>
        ) : (
          <>
            <ul className="mt-4 list-disc space-y-1.5 pl-5 text-ui leading-relaxed text-fg2">
              {CONTENT_KEYS.map((key) => (
                <li key={key}>{t(key)}</li>
              ))}
            </ul>
            <label className="mt-4 flex items-start gap-2 text-ui leading-relaxed text-fg2">
              <Checkbox
                checked={includeLogs}
                onChange={(event) => setIncludeLogs(event.currentTarget.checked)}
                disabled={state.kind === 'exporting'}
              />
              <span>
                {t('about.diagnostics.includeLogs')}
                <span className="mt-1 block text-note text-muted">
                  {t('about.diagnostics.includeLogsHint')}
                </span>
              </span>
            </label>
            {state.kind === 'failed' && (
              <p className="mt-3 text-ui text-danger">{t('about.diagnostics.failed')}</p>
            )}
            <p className="mt-4 text-note leading-relaxed text-muted">
              {t('about.diagnostics.privacy')}
            </p>
          </>
        )}
        <DialogFooter>
          {state.kind === 'done' ? (
            <Button variant="secondary" onClick={() => close(false)}>
              {t('about.diagnostics.close')}
            </Button>
          ) : (
            <>
              <Button variant="secondary" onClick={() => close(false)}>
                {t('about.diagnostics.cancel')}
              </Button>
              <Button disabled={state.kind === 'exporting'} onClick={() => void start()}>
                {state.kind === 'exporting'
                  ? t('about.diagnostics.exporting')
                  : t('about.diagnostics.export')}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
