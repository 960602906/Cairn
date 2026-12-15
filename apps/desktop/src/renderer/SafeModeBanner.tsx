/**
 * 安全模式常驻横幅（M12-02）：仅在安全模式激活时显示原因与「导出诊断信息」「退出安全模式并重启」动作。
 */
import { useEffect, useState } from 'react'
import { ShieldAlert } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { SafeModeStatus } from '@cairn/protocol'
import { useSessionStore } from './store-context.js'

export function SafeModeBanner() {
  const { t } = useTranslation('session')
  const getSafeMode = useSessionStore((s) => s.getSafeMode)
  const exportDiagnostics = useSessionStore((s) => s.exportDiagnostics)
  const exitSafeMode = useSessionStore((s) => s.exitSafeMode)
  const [status, setStatus] = useState<SafeModeStatus | undefined>(undefined)
  const [exporting, setExporting] = useState(false)

  useEffect(() => {
    let cancelled = false
    if (typeof getSafeMode !== 'function') return undefined
    void getSafeMode().then((next) => {
      if (!cancelled && next?.enabled) setStatus(next)
    })
    return () => {
      cancelled = true
    }
  }, [getSafeMode])

  if (!status?.enabled) return null

  const detail =
    status.reason === 'crash_loop'
      ? t('safeMode.reasonCrashLoop', { count: status.recentCrashCount })
      : t('safeMode.reasonManual')

  const handleExport = () => {
    if (exporting) return
    setExporting(true)
    void exportDiagnostics({ includeLogs: true }).finally(() => setExporting(false))
  }

  return (
    <div
      role="status"
      data-testid="safe-mode-banner"
      className="z-20 flex flex-wrap items-center justify-between gap-3 border-b border-warn/30 bg-warn-soft px-4 py-2 text-ui text-fg"
    >
      <div className="flex min-w-0 items-center gap-2.5">
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-item bg-warn/15 text-warn [&_svg]:size-4">
          <ShieldAlert />
        </span>
        <div className="min-w-0">
          <span className="font-medium text-fg">{t('safeMode.title')}</span>
          <span className="ml-2 text-note text-fg2">{detail}</span>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <button
          type="button"
          disabled={exporting}
          onClick={handleExport}
          className="inline-flex h-7 items-center rounded-item bg-raise px-2.5 text-note text-fg outline-none hover:bg-hover disabled:opacity-60"
        >
          {t('safeMode.exportDiagnostics')}
        </button>
        <button
          type="button"
          onClick={() => void exitSafeMode()}
          className="inline-flex h-7 items-center rounded-item bg-accent px-2.5 text-note font-medium text-on-accent outline-none hover:opacity-90"
        >
          {t('safeMode.exitAndRestart')}
        </button>
      </div>
    </div>
  )
}
