/**
 * 项目 Hooks 配置哈希信任提示条与只读审查对话框（M14 H-05）。
 *
 * 当项目的 `.cairn/hooks.json` 处于 `untrusted` 或 `changed` 状态时显示非阻塞横幅；
 * 点击「查看并决定」弹出只读预览，展示全部待执行命令与 SHA-256 哈希，用户可显式信任或保持禁用。
 */
import type { HooksStatusResult } from '@cairn/protocol'
import { ShieldAlert } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getMainApi, type MainApi } from './api.js'
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from './ui/index.js'

export function HookTrustBanner({
  projectId,
  sessionId,
  api,
}: {
  readonly projectId: string
  readonly sessionId?: string | undefined
  readonly api?: Pick<MainApi, 'request'> | undefined
}) {
  const { t } = useTranslation('session')
  const client = api ?? getMainApi()
  const [status, setStatus] = useState<HooksStatusResult>()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!client) return
    let cancelled = false
    void client
      .request('hooks.status', {
        projectId,
        ...(sessionId === undefined ? {} : { sessionId }),
      })
      .then((res) => {
        if (!cancelled) setStatus(res)
      })
      .catch(() => {
        if (!cancelled) setStatus(undefined)
      })
    return () => {
      cancelled = true
    }
  }, [client, projectId, sessionId])

  const project = status?.project
  if (
    !client ||
    project === undefined ||
    (project.trustStatus !== 'untrusted' && project.trustStatus !== 'changed') ||
    project.sha256 === undefined
  ) {
    return null
  }

  const sha256 = project.sha256
  const bannerText =
    project.trustStatus === 'changed'
      ? t('chat.hookTrust.bannerChanged')
      : t('chat.hookTrust.bannerUntrusted')

  const approve = async () => {
    setBusy(true)
    setFailed(false)
    try {
      await client.request('hooks.trust', { projectId, sha256 })
      const next = await client.request('hooks.status', {
        projectId,
        ...(sessionId === undefined ? {} : { sessionId }),
      })
      setStatus(next)
      setOpen(false)
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <div
        role="region"
        aria-label={bannerText}
        data-testid="hook-trust-banner"
        className="flex shrink-0 items-center justify-between gap-3 border-b border-warn/30 bg-warn-soft px-4 py-1.5 text-note text-fg"
      >
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-item bg-warn/15 text-warn [&_svg]:size-3.5">
            <ShieldAlert />
          </span>
          <span className="min-w-0 truncate" title={bannerText}>
            {failed ? t('chat.hookTrust.failed') : bannerText}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex h-7 shrink-0 items-center rounded-item bg-ink px-2.5 text-note font-medium text-ink-fg outline-none hover:opacity-90"
        >
          {t('chat.hookTrust.review')}
        </button>
      </div>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <div className="flex flex-col gap-1">
            <DialogTitle>{t('chat.hookTrust.dialogTitle')}</DialogTitle>
            <DialogDescription>{t('chat.hookTrust.dialogDescription')}</DialogDescription>
          </div>
          <div className="flex flex-col gap-2 text-note">
            <div className="font-mono text-micro text-muted">
              {t('chat.hookTrust.fileHash', { hash: project.sha256.slice(0, 16) })}
            </div>
            {project.hooks.length === 0 ? (
              <div className="rounded-item bg-sunk px-3 py-2 text-muted">
                {t('chat.hookTrust.emptyHooks')}
              </div>
            ) : (
              <ul className="flex max-h-60 flex-col gap-1.5 overflow-y-auto">
                {project.hooks.map((hook, idx) => (
                  <li
                    key={`${hook.event}-${hook.id ?? idx}`}
                    className="rounded-item bg-sunk px-3 py-2 font-mono text-micro"
                  >
                    <div className="font-medium text-fg">
                      {hook.event}
                      {hook.id ? ` · ${hook.id}` : ''}
                    </div>
                    <div className="mt-0.5 break-all text-fg2">{hook.command}</div>
                  </li>
                ))}
              </ul>
            )}
            {failed && <div className="text-danger">{t('chat.hookTrust.failed')}</div>}
          </div>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setOpen(false)}>
              {t('chat.hookTrust.keepDisabled')}
            </Button>
            <Button disabled={busy} onClick={() => void approve()}>
              {busy ? t('chat.hookTrust.trusting') : t('chat.hookTrust.trust')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
