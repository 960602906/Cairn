/**
 * 项目受限模式提示条（ADR-0068，M13-03）：未信任（或安全模式下）的项目在会话顶部显示非阻塞提示，
 * 用户可在此确认信任；信任可在工作空间菜单中随时撤销。
 */
import { ShieldAlert } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useSessionStore } from './store-context.js'

export function ProjectTrustBanner({ projectId }: { readonly projectId: string }) {
  const { t } = useTranslation('session')
  const project = useSessionStore((s) => s.projects.find((item) => item.projectId === projectId))
  const updateProject = useSessionStore((s) => s.updateProject)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  if (project === undefined || project.trustState === 'trusted') return null

  const trust = async () => {
    setBusy(true)
    setFailed(false)
    const saved = await updateProject(projectId, { trustState: 'trusted' })
    if (saved === undefined) setFailed(true)
    setBusy(false)
  }

  return (
    <div
      role="region"
      aria-label={t('chat.trust.banner')}
      data-testid="project-trust-banner"
      className="flex shrink-0 items-center justify-between gap-3 border-b border-warn/30 bg-warn-soft px-4 py-1.5 text-note text-fg"
    >
      <div className="flex min-w-0 items-center gap-2">
        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-item bg-warn/15 text-warn [&_svg]:size-3.5">
          <ShieldAlert />
        </span>
        <span className="min-w-0 truncate" title={t('chat.trust.banner')}>
          {failed ? t('chat.trust.failed') : t('chat.trust.banner')}
        </span>
      </div>
      <button
        type="button"
        disabled={busy}
        onClick={() => void trust()}
        className="inline-flex h-7 shrink-0 items-center rounded-item bg-accent px-2.5 text-note font-medium text-on-accent outline-none hover:opacity-90 disabled:opacity-60"
      >
        {busy ? t('chat.trust.trusting') : t('chat.trust.trust')}
      </button>
    </div>
  )
}
