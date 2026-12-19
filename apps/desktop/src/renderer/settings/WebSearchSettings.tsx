/**
 * 设置 → 通用 → 网页搜索（M13-01）：为 `web_search` 配置可选的 Brave / Tavily API Key。
 *
 * Key 走现有的 `credentials.*` 命令保存在本机凭据服务里，界面只显示是否已配置与末 4 位；
 * 主进程读取后只用于搜索请求，不下发给 Agent 宿主。
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Globe } from 'lucide-react'
import { WEB_SEARCH_CREDENTIAL_REFS, type WebSearchProvider } from '@cairn/protocol'
import type { CredentialStatus } from '../session-store.js'
import { useSessionStore } from '../store-context.js'
import { Button } from '../ui/index.js'
import { Field, inputClass, SettingsGroup } from './Field.js'

type Status = CredentialStatus | 'loading' | 'failed'

type Message = 'saved' | 'cleared' | 'saveFailed' | 'clearFailed'

function WebSearchKeyField({
  provider,
  label,
  hint,
}: {
  readonly provider: WebSearchProvider
  readonly label: string
  readonly hint: string
}) {
  const { t } = useTranslation('settings')
  const id = useId()
  const refName = WEB_SEARCH_CREDENTIAL_REFS[provider]
  const credentialStatus = useSessionStore((s) => s.credentialStatus)
  const saveCredential = useSessionStore((s) => s.saveCredential)
  const deleteCredential = useSessionStore((s) => s.deleteCredential)
  const [status, setStatus] = useState<Status>('loading')
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<Message | null>(null)

  useEffect(() => {
    let cancelled = false
    void credentialStatus(refName).then((result) => {
      if (!cancelled) setStatus(result ?? 'failed')
    })
    return () => {
      cancelled = true
    }
  }, [credentialStatus, refName])

  const refresh = async () => {
    const next = await credentialStatus(refName)
    setStatus(next ?? 'failed')
  }

  const save = async () => {
    const secret = value.trim()
    setBusy(true)
    setMessage(null)
    const ok = await saveCredential(refName, secret)
    setBusy(false)
    if (!ok) {
      setMessage('saveFailed')
      return
    }
    setValue('')
    setMessage('saved')
    await refresh()
  }

  const clear = async () => {
    setBusy(true)
    setMessage(null)
    const ok = await deleteCredential(refName)
    setBusy(false)
    if (!ok) {
      setMessage('clearFailed')
      return
    }
    setMessage('cleared')
    await refresh()
  }

  const statusText =
    status === 'loading'
      ? t('general.webSearch.checking')
      : status === 'failed'
        ? t('general.webSearch.statusFailed')
        : status.configured
          ? status.last4 === undefined
            ? t('general.webSearch.configuredNoLast4')
            : t('general.webSearch.configured', { last4: status.last4 })
          : t('general.webSearch.notConfigured')

  return (
    <Field label={label} labelFor={id} hint={hint}>
      <div className="flex flex-col gap-2">
        <div className="flex items-center gap-2">
          <input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            className={inputClass}
            value={value}
            placeholder={t('general.webSearch.placeholder')}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
          />
          <Button
            size="sm"
            variant="primary"
            aria-label={`${t('general.webSearch.save')} ${label}`}
            disabled={busy || value.trim() === ''}
            onClick={() => void save()}
          >
            {t('general.webSearch.save')}
          </Button>
          {typeof status === 'object' && status.configured && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={`${t('general.webSearch.clear')} ${label}`}
              disabled={busy}
              onClick={() => void clear()}
            >
              {t('general.webSearch.clear')}
            </Button>
          )}
        </div>
        <p className="text-note text-muted">{statusText}</p>
        {message !== null && (
          <p className="text-note text-muted" role="status">
            {t(`general.webSearch.${message}`)}
          </p>
        )}
      </div>
    </Field>
  )
}

export function WebSearchSettings() {
  const { t } = useTranslation('settings')
  return (
    <SettingsGroup
      icon={<Globe />}
      title={t('general.webSearch.title')}
      description={t('general.webSearch.description')}
    >
      <WebSearchKeyField
        provider="brave"
        label={t('general.webSearch.brave.label')}
        hint={t('general.webSearch.brave.hint')}
      />
      <WebSearchKeyField
        provider="tavily"
        label={t('general.webSearch.tavily.label')}
        hint={t('general.webSearch.tavily.hint')}
      />
    </SettingsGroup>
  )
}
