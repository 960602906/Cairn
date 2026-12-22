/** 历史轮次操作：从此轮创建分支会话（M15-05）。 */
import { GitFork } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SessionView } from '@cairn/core'
import { ForkSessionDialog } from './ForkSessionDialog.js'
import { forkUpToSeqForTurn } from './message-stream/fork-seq.js'
import { useSessionStore } from './store-context.js'
import { IconButton } from './ui/index.js'

export function ForkTurnButton({
  view,
  runId,
  turnId,
  defaultTitle,
}: {
  readonly view: SessionView
  readonly runId: string
  readonly turnId: string
  readonly defaultTitle?: string | undefined
}) {
  const { t } = useTranslation('session')
  const selectSession = useSessionStore((s) => s.selectSession)
  const refreshSessions = useSessionStore((s) => s.refreshSessions)
  const [open, setOpen] = useState(false)
  const upToSeq = forkUpToSeqForTurn(view, runId, turnId)
  if (upToSeq === undefined) return null

  return (
    <>
      <IconButton
        label={t('message.forkTurn')}
        size="icon-sm"
        data-testid="fork-turn-button"
        onClick={() => setOpen(true)}
      >
        <GitFork />
      </IconButton>
      {open && (
        <ForkSessionDialog
          sessionId={view.sessionId}
          upToSeq={upToSeq}
          {...(defaultTitle ? { defaultTitle } : {})}
          onClose={() => setOpen(false)}
          onForked={async (newSessionId) => {
            setOpen(false)
            await refreshSessions?.()
            await selectSession(newSessionId)
          }}
        />
      )}
    </>
  )
}
