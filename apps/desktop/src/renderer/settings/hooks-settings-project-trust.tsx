/** 项目 Hooks SHA-256 信任状态与信任 / 撤销操作（M14 H-05）。 */
import type { HooksStatusResult } from '@cairn/protocol'
import { useTranslation } from 'react-i18next'
import { Button } from '../ui/index.js'

export function HooksProjectTrustActions({
  status,
  busy,
  onTrust,
  onRevoke,
}: {
  readonly status: HooksStatusResult['project'] | undefined
  readonly busy: boolean
  readonly onTrust: (sha256: string) => void
  readonly onRevoke: () => void
}) {
  const { t } = useTranslation('settings')
  if (!status) return null
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="rounded-full bg-sunk px-2 py-0.5 text-caption text-fg2">
        {t(`hooks.project.status.${status.trustStatus}`)}
      </span>
      {(status.trustStatus === 'untrusted' || status.trustStatus === 'changed') &&
        status.sha256 !== undefined && (
          <Button size="sm" disabled={busy} onClick={() => onTrust(status.sha256!)}>
            {t('hooks.project.trust')}
          </Button>
        )}
      {status.trustStatus === 'trusted' && (
        <Button size="sm" variant="ghost" disabled={busy} onClick={onRevoke}>
          {t('hooks.project.revoke')}
        </Button>
      )}
    </div>
  )
}
