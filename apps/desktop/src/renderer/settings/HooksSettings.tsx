/**
 * 生命周期 Hooks 设置页（M14 H-05）：
 * 只读展示全局与当前项目的 Hooks、SHA-256 信任状态、撤销/重新信任及单条试运行。
 */
import type { HookConfig, HooksStatusResult, HooksTestResult } from '@cairn/protocol'
import { ShieldAlert, Webhook } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getMainApi, type MainApi } from '../api.js'
import { useSessionStore } from '../store-context.js'
import { Button } from '../ui/index.js'
import { SettingsHeader } from './SettingsPage.js'

export function HooksSettings({
  api,
}: {
  readonly api?: Pick<MainApi, 'request'> | undefined
} = {}) {
  const { t } = useTranslation('settings')
  const client = api ?? getMainApi()
  const activeSession = useSessionStore((s) =>
    s.activeSessionId === undefined
      ? undefined
      : s.sessions.find((item) => item.sessionId === s.activeSessionId),
  )
  const activeProject = useSessionStore((s) =>
    activeSession === undefined
      ? s.projects[0]
      : (s.projects.find((item) => item.path === activeSession.projectPath) ?? s.projects[0]),
  )
  const projectId = activeProject?.projectId

  const [status, setStatus] = useState<HooksStatusResult>()
  const [loadFailed, setLoadFailed] = useState(false)
  const [busyAction, setBusyAction] = useState(false)
  const [testingKey, setTestingKey] = useState<string>()
  const [testResults, setTestResults] = useState<Readonly<Record<string, HooksTestResult>>>({})

  const load = useCallback(async () => {
    if (!client) return
    setLoadFailed(false)
    try {
      const next = await client.request('hooks.status', {
        ...(projectId === undefined ? {} : { projectId }),
        ...(activeSession === undefined ? {} : { sessionId: activeSession.sessionId }),
      })
      setStatus(next)
    } catch {
      setLoadFailed(true)
    }
  }, [client, projectId, activeSession])

  useEffect(() => {
    void load()
  }, [load])

  const trustProject = async (sha256: string) => {
    setBusyAction(true)
    try {
      await client!.request('hooks.trust', { projectId: projectId!, sha256 })
      await load()
    } finally {
      setBusyAction(false)
    }
  }

  const revokeProject = async () => {
    setBusyAction(true)
    try {
      await client!.request('hooks.revoke', { projectId: projectId! })
      await load()
    } finally {
      setBusyAction(false)
    }
  }

  const runTest = async (key: string, hook: HookConfig) => {
    setTestingKey(key)
    try {
      const result = await client!.request('hooks.test', {
        projectId: projectId!,
        ...(activeSession === undefined ? {} : { sessionId: activeSession.sessionId }),
        event: hook.event,
        command: hook.command,
        ...(hook.timeoutMs === undefined ? {} : { timeoutMs: hook.timeoutMs }),
      })
      setTestResults((prev) => ({ ...prev, [key]: result }))
    } finally {
      setTestingKey(undefined)
    }
  }

  const renderHookList = (prefix: string, hooks: readonly HookConfig[], canTest: boolean) => (
    <ul className="flex flex-col gap-2">
      {hooks.map((hook, idx) => {
        const key = `${prefix}-${hook.event}-${hook.id ?? idx}`
        const result = testResults[key]
        const running = testingKey === key
        return (
          <li key={key} className="rounded-item border border-hair bg-sunk/60 px-3 py-2 text-note">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0 font-mono text-micro text-fg">
                <span className="font-medium">{hook.event}</span>
                {hook.id ? ` · ${hook.id}` : ''}
              </div>
              {canTest && projectId !== undefined && status?.safeMode !== true && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={running}
                  onClick={() => void runTest(key, hook)}
                >
                  {running ? t('hooks.test.running') : t('hooks.test.run')}
                </Button>
              )}
            </div>
            <div className="mt-1 break-all font-mono text-micro text-fg2">{hook.command}</div>
            {result && (
              <div className="mt-1.5 border-t-hairline border-hair pt-1 font-mono text-micro text-muted">
                <span>
                  {result.decision === 'block'
                    ? t('hooks.test.blocked', { durationMs: result.durationMs })
                    : result.decision === 'error'
                      ? t('hooks.test.error', { durationMs: result.durationMs })
                      : t('hooks.test.passed', { durationMs: result.durationMs })}
                </span>
                {result.reasonSummary && (
                  <div className="mt-0.5 truncate text-fg2">{result.reasonSummary}</div>
                )}
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )

  return (
    <div className="flex flex-col gap-6">
      <SettingsHeader
        icon={<Webhook />}
        title={t('section.hooks.title')}
        description={t('section.hooks.description')}
      />

      {status?.safeMode && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-item border border-warn/30 bg-warn-soft px-3 py-2 text-note text-fg"
        >
          <ShieldAlert className="size-4 shrink-0 text-warn" />
          <span>{t('hooks.safeModeNotice')}</span>
        </div>
      )}

      {loadFailed && <div className="text-note text-danger">{t('hooks.loadFailed')}</div>}

      <section className="flex flex-col gap-2">
        <h3 className="text-ui font-medium text-fg">{t('hooks.global.title')}</h3>
        {status?.global.hooks.length ? (
          renderHookList('global', status.global.hooks, true)
        ) : (
          <div className="rounded-item bg-sunk px-3 py-2 text-note text-muted">
            {t('hooks.global.empty')}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-ui font-medium text-fg">{t('hooks.project.title')}</h3>
          {status?.project && (
            <div className="flex items-center gap-2">
              <span className="rounded-item bg-sunk px-2 py-0.5 text-micro text-fg2">
                {t(`hooks.project.status.${status.project.trustStatus}`)}
              </span>
              {(status.project.trustStatus === 'untrusted' ||
                status.project.trustStatus === 'changed') &&
                status.project.sha256 !== undefined && (
                  <Button
                    size="sm"
                    disabled={busyAction}
                    onClick={() => void trustProject(status.project!.sha256!)}
                  >
                    {t('hooks.project.trust')}
                  </Button>
                )}
              {status.project.trustStatus === 'trusted' && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busyAction}
                  onClick={() => void revokeProject()}
                >
                  {t('hooks.project.revoke')}
                </Button>
              )}
            </div>
          )}
        </div>
        {projectId === undefined ? (
          <div className="rounded-item bg-sunk px-3 py-2 text-note text-muted">
            {t('hooks.project.noProject')}
          </div>
        ) : status?.project === undefined || status.project.trustStatus === 'none' ? (
          <div className="rounded-item bg-sunk px-3 py-2 text-note text-muted">
            {t('hooks.project.none')}
          </div>
        ) : (
          renderHookList('project', status.project.hooks, status.project.trustStatus === 'trusted')
        )}
      </section>
    </div>
  )
}
