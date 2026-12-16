/**
 * 设置页「记忆 → 提取与策略」中的语义检索（Embedding）配置区块（ADR-0062 §3）。
 */
import { Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ModelRef } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { Button } from '../ui/index.js'
import { inputClass, selectClass, SettingsGroup } from './Field.js'

function defaultEmbeddingModelId(kind: string): string {
  return kind === 'gemini' ? 'text-embedding-004' : 'text-embedding-3-small'
}

export function MemoryEmbeddingSection() {
  const { t } = useTranslation('settings')
  const settings = useSessionStore((s) => s.settings)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const getEmbeddingStatus = useSessionStore((s) => s.getMemoryEmbeddingStatus)
  const testEmbedding = useSessionStore((s) => s.testMemoryEmbedding)

  const providers = settings?.providers ?? []
  const configured = settings?.memoryEmbeddingModel
  const [providerId, setProviderId] = useState(configured?.providerId ?? '')
  const [modelId, setModelId] = useState(configured?.modelId ?? '')
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<
    { readonly ok: true; readonly dims: number } | { readonly ok: false; readonly error: string }
  >()
  const [status, setStatus] = useState<{ readonly indexed: number; readonly total: number }>()

  useEffect(() => {
    setProviderId(configured?.providerId ?? '')
    setModelId(configured?.modelId ?? '')
  }, [configured?.providerId, configured?.modelId])

  useEffect(() => {
    if (typeof getEmbeddingStatus !== 'function') return
    let cancelled = false
    void getEmbeddingStatus().then((res) => {
      if (!cancelled && res) setStatus({ indexed: res.indexed, total: res.total })
    })
    return () => {
      cancelled = true
    }
  }, [getEmbeddingStatus, configured?.providerId, configured?.modelId])

  const commitModel = async (nextProviderId: string, nextModelId: string) => {
    const trimmed = nextModelId.trim()
    if (!nextProviderId || !trimmed) {
      await updateSettings({ memoryEmbeddingModel: null })
      return
    }
    const ref: ModelRef = { providerId: nextProviderId, modelId: trimmed }
    await updateSettings({ memoryEmbeddingModel: ref })
  }

  const handleProviderChange = (nextProviderId: string) => {
    setProviderId(nextProviderId)
    setTestResult(undefined)
    if (!nextProviderId) {
      setModelId('')
      void updateSettings({ memoryEmbeddingModel: null })
      return
    }
    const provider = providers.find((item) => item.id === nextProviderId)
    const nextModel =
      provider && (!modelId.trim() || configured?.providerId !== nextProviderId)
        ? defaultEmbeddingModelId(provider.kind)
        : modelId.trim()
    setModelId(nextModel)
    void commitModel(nextProviderId, nextModel)
  }

  const handleTest = async () => {
    const trimmed = modelId.trim()
    if (!providerId || !trimmed || typeof testEmbedding !== 'function') return
    setTesting(true)
    setTestResult(undefined)
    try {
      await commitModel(providerId, trimmed)
      const res = await testEmbedding({ providerId, modelId: trimmed })
      if (res?.ok && res.dims !== undefined) {
        setTestResult({ ok: true, dims: res.dims })
      } else {
        setTestResult({ ok: false, error: res?.error ?? 'Unknown error' })
      }
    } finally {
      setTesting(false)
    }
  }

  return (
    <SettingsGroup
      icon={<Sparkles />}
      title={t('section.memory.embedding.group')}
      description={t('section.memory.embedding.groupHint')}
    >
      <div className="flex flex-col gap-3 px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="memory-embedding-provider" className="text-ui font-medium text-fg">
            {t('section.memory.embedding.providerLabel')}
          </label>
          <select
            id="memory-embedding-provider"
            aria-label={t('section.memory.embedding.providerLabel')}
            value={providerId}
            onChange={(event) => handleProviderChange(event.target.value)}
            className={selectClass}
          >
            <option value="">{t('section.memory.embedding.off')}</option>
            {providers.map((provider) => (
              <option
                key={provider.id}
                value={provider.id}
                disabled={provider.kind === 'anthropic'}
              >
                {provider.kind === 'anthropic'
                  ? t('section.memory.embedding.unsupported', { name: provider.displayName })
                  : provider.displayName}
              </option>
            ))}
          </select>
        </div>

        {providerId !== '' && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor="memory-embedding-model" className="text-ui font-medium text-fg">
              {t('section.memory.embedding.modelLabel')}
            </label>
            <div className="flex items-center gap-2">
              <input
                id="memory-embedding-model"
                aria-label={t('section.memory.embedding.modelLabel')}
                value={modelId}
                placeholder={t('section.memory.embedding.modelPlaceholder')}
                onChange={(event) => {
                  setModelId(event.target.value)
                  setTestResult(undefined)
                }}
                onBlur={() => void commitModel(providerId, modelId)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    void commitModel(providerId, modelId)
                  }
                }}
                className={inputClass}
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={testing || modelId.trim() === ''}
                onClick={() => void handleTest()}
              >
                {testing
                  ? t('section.memory.embedding.testing')
                  : t('section.memory.embedding.test')}
              </Button>
            </div>
          </div>
        )}

        {testResult && (
          <p
            role="status"
            className={testResult.ok ? 'text-caption text-ok' : 'text-caption text-danger'}
          >
            {testResult.ok
              ? t('section.memory.embedding.testOk', { dims: testResult.dims })
              : t('section.memory.embedding.testFailed', { error: testResult.error })}
          </p>
        )}

        {status !== undefined && (
          <p className="text-caption text-muted">
            {t('section.memory.embedding.status', {
              indexed: status.indexed,
              total: status.total,
            })}
          </p>
        )}
      </div>
    </SettingsGroup>
  )
}
