/**
 * 权限规则试运行器面板（M15-03）：输入测试工具与命令/路径，无副作用调用 `permissions.test`
 * 实时展示最终判定、胜出来源、命令分段、触发的强制守卫与完整命中规则链。
 */
import { useId, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { PermissionExplainResult, PermissionMode } from '@cairn/protocol'
import { getMainApi, type MainApi } from '../api.js'
import { useSessionStore } from '../store-context.js'
import { Button, cn } from '../ui/index.js'
import { Field, inputClass, selectClass, SettingsCard } from './Field.js'
import { GLOBAL_SCOPE } from './permissions-model.js'

const TEST_TOOLS = ['run_command', 'edit_file', 'write_file', 'read_file', 'web_fetch'] as const

const DECISION_TONES = {
  allow: 'bg-ok-soft text-ok',
  ask: 'bg-warn-soft text-warn',
  deny: 'bg-danger-soft text-danger',
} as const

export interface PermissionRuleTesterProps {
  readonly mode: PermissionMode
  readonly api?: MainApi
}

export function PermissionRuleTester({ mode, api }: PermissionRuleTesterProps) {
  const { t } = useTranslation('settings')
  const projects = useSessionStore((s) => s.projects)
  const [tool, setTool] = useState<string>('run_command')
  const [target, setTarget] = useState('')
  const [scope, setScope] = useState<string>(GLOBAL_SCOPE)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<PermissionExplainResult | null>(null)
  const [error, setError] = useState(false)
  const toolId = useId()
  const targetId = useId()
  const scopeId = useId()

  const runTest = async (event: FormEvent) => {
    event.preventDefault()
    const client = api ?? getMainApi()
    if (!client) {
      setError(true)
      return
    }
    setRunning(true)
    setError(false)
    try {
      const res = await client.request('permissions.test', {
        tool,
        target: target.trim(),
        mode,
        ...(scope !== GLOBAL_SCOPE ? { projectId: scope } : {}),
      })
      setResult(res)
    } catch {
      setError(true)
    } finally {
      setRunning(false)
    }
  }

  return (
    <SettingsCard aria-label={t('permissions.tester.title')}>
      <div className="flex flex-col gap-1">
        <h3 className="text-heading text-fg">{t('permissions.tester.title')}</h3>
        <p className="text-note text-muted">{t('permissions.tester.hint')}</p>
      </div>
      <form onSubmit={(e) => void runTest(e)} className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3 max-[640px]:grid-cols-1">
          <Field label={t('permissions.tester.tool')} labelFor={toolId}>
            <select
              id={toolId}
              className={selectClass}
              value={tool}
              onChange={(e) => setTool(e.target.value)}
            >
              {TEST_TOOLS.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('permissions.form.scope')} labelFor={scopeId}>
            <select
              id={scopeId}
              className={selectClass}
              value={scope}
              onChange={(e) => setScope(e.target.value)}
            >
              <option value={GLOBAL_SCOPE}>{t('permissions.scope.global')}</option>
              {projects.map((p) => (
                <option key={p.projectId} value={p.projectId}>
                  {t('permissions.scope.project', { name: p.name })}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label={t('permissions.tester.target')} labelFor={targetId}>
          <div className="flex items-center gap-2">
            <input
              id={targetId}
              className={cn(inputClass, 'flex-1 font-mono text-ui')}
              value={target}
              placeholder={
                tool === 'run_command'
                  ? t('permissions.tester.commandPlaceholder')
                  : t('permissions.tester.pathPlaceholder')
              }
              onChange={(e) => setTarget(e.target.value)}
            />
            <Button type="submit" variant="primary" disabled={running}>
              {running ? t('permissions.tester.running') : t('permissions.tester.run')}
            </Button>
          </div>
        </Field>
      </form>

      {error && (
        <p role="alert" className="text-note text-danger">
          {t('permissions.tester.failed')}
        </p>
      )}

      {result !== null && (
        <div className="flex flex-col gap-2 rounded-item bg-sunk p-3 text-note">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium text-fg">{t('permissions.tester.resultLabel')}</span>
            <span
              className={cn(
                'rounded-xs px-2 py-0.5 text-caption font-medium',
                DECISION_TONES[result.finalDecision],
              )}
            >
              {t(`permissions.effect.${result.finalDecision}`)}
            </span>
            <span className="text-muted">
              {t(`permissions.tester.source.${result.winningSource}`)}
            </span>
          </div>

          {result.guard !== undefined && (
            <p className="text-caption text-muted">
              {t('permissions.tester.guardHit', {
                reason: result.guard.reasonCode,
                effect: t(`permissions.effect.${result.guard.effect}`),
              })}
            </p>
          )}

          {result.parsedCommand !== undefined && result.parsedCommand.segments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-caption text-muted">
              <span>{t('permissions.tester.segments')}</span>
              {result.parsedCommand.segments.map((seg, idx) => (
                <code key={idx} className="rounded bg-raise px-1.5 py-0.5 font-mono text-fg">
                  {seg}
                </code>
              ))}
              {!result.parsedCommand.reliable && (
                <span className="text-warn">{t('permissions.tester.unreliableCommand')}</span>
              )}
            </div>
          )}

          {result.matchedRules.length === 0 ? (
            <p className="text-caption text-muted">{t('permissions.tester.noRulesMatched')}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {result.matchedRules.map((item) => (
                <li key={item.id} className="flex items-center gap-2 text-caption">
                  <span
                    className={cn(
                      'rounded-xs px-1.5 py-px font-medium',
                      DECISION_TONES[item.effect],
                    )}
                  >
                    {t(`permissions.effect.${item.effect}`)}
                  </span>
                  <code className="font-mono text-fg">{item.id}</code>
                  {item.suppressed && (
                    <span className="text-faint">{t('permissions.tester.suppressed')}</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </SettingsCard>
  )
}
