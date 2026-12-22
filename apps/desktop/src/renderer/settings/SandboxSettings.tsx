/**
 * 设置页“命令沙箱”（M5-05，ADR-0034）：默认档位、网络策略、不可用行为与能力状态。
 *
 * - 档位提供 `read-only`、`workspace-write` 与 `danger-full-access`，均可保存为默认值。
 * - 受限令牌机制不隔离网络；这里必须如实显示“网络未隔离”，不能只按所选策略暗示已隔离。
 * - 能力探测结果来自主进程（`sandbox.status`）；失败时在界面提示，不静默隐藏。
 */
import { useTranslation } from 'react-i18next'
import { Check, ShieldCheck, ShieldOff, X } from 'lucide-react'
import { SANDBOX_DOMAIN_PRESETS, type SandboxDomainPresetId } from '@cairn/core'
import {
  DEFAULT_SANDBOX_NETWORK,
  DEFAULT_SANDBOX_PROFILE,
  DEFAULT_SANDBOX_UNAVAILABLE,
  SandboxStatus as SandboxStatusSchema,
  type SandboxDefaultProfile,
  type SandboxNetwork,
  type SandboxStatus,
  type SandboxUnavailableBehavior,
} from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { sandboxReason } from '../sandbox-labels.js'
import { cn, SegmentedControl, Spinner } from '../ui/index.js'
import { Field, SettingsGroup } from './Field.js'
import { useSettingsData } from './settings-data-cache.js'

const PROFILE_OPTIONS: readonly SandboxDefaultProfile[] = [
  'read-only',
  'workspace-write',
  'danger-full-access',
]
const NETWORK_OPTIONS: readonly SandboxNetwork[] = ['none', 'allowlist', 'internet', 'private']
const PRESET_IDS: readonly SandboxDomainPresetId[] = ['npm', 'pypi', 'github', 'crates', 'golang']
const UNAVAILABLE_OPTIONS: readonly SandboxUnavailableBehavior[] = ['deny', 'ask']
const WINDOWS_CHECK_KEYS = ['restrictedToken', 'lowIntegrity', 'jobObject', 'appContainer'] as const
const DARWIN_CHECK_KEYS = ['seatbelt'] as const
const LINUX_CHECK_KEYS = ['landlock', 'seccomp'] as const

function CapabilityPanel({ status }: { readonly status: SandboxStatus | 'loading' | 'failed' }) {
  const { t } = useTranslation('settings')
  const { t: tc } = useTranslation('common')

  if (status === 'loading') {
    return (
      <div
        data-testid="sandbox-capability"
        className="flex items-center gap-2 rounded-card bg-sunk px-3.5 py-3 text-note text-muted"
      >
        <Spinner className="size-3.5" />
        {t('general.sandbox.status.loading')}
      </div>
    )
  }

  if (status === 'failed') {
    return (
      <div
        data-testid="sandbox-capability"
        className="flex flex-col gap-1 rounded-card bg-danger-soft px-3.5 py-3"
      >
        <p className="flex items-center gap-2 text-ui text-danger">
          <ShieldOff aria-hidden className="size-4 shrink-0" />
          {t('general.sandbox.status.failed')}
        </p>
        <p className="text-note text-muted">{t('general.sandbox.capabilityNote')}</p>
      </div>
    )
  }

  const { capability } = status
  const available = capability.available && capability.mechanism !== 'none'
  const mechanism = tc(`sandbox.mechanism.${capability.mechanism}`)
  const preferred = tc(`sandbox.mechanism.${status.mechanism}`)
  const fallback = available && capability.mechanism !== status.mechanism
  const network = capability.networkIsolated
    ? tc(`sandbox.network.${status.policy.network}`)
    : tc('sandbox.network.notIsolated')

  const checkKeys =
    status.platform === 'darwin'
      ? DARWIN_CHECK_KEYS
      : status.platform === 'linux'
        ? LINUX_CHECK_KEYS
        : WINDOWS_CHECK_KEYS

  return (
    <div
      data-testid="sandbox-capability"
      data-sandbox-available={String(available)}
      className="flex flex-col gap-2.5 rounded-card bg-sunk px-3.5 py-3"
    >
      <p
        className={cn(
          'flex items-center gap-2 text-ui font-medium',
          available ? 'text-ok' : 'text-danger',
        )}
      >
        {available ? (
          <ShieldCheck aria-hidden className="size-4 shrink-0" />
        ) : (
          <ShieldOff aria-hidden className="size-4 shrink-0" />
        )}
        {available
          ? t('general.sandbox.status.available', { mechanism })
          : t('general.sandbox.status.unavailable', {
              reason: sandboxReason(tc, capability.reason),
            })}
      </p>
      {fallback && (
        <p className="text-note text-warn">
          {t('general.sandbox.status.fallback', { preferred, actual: mechanism })}
        </p>
      )}
      <p className="text-note text-fg2">{t('general.sandbox.status.network', { network })}</p>
      {capability.supported ? (
        <div className="flex flex-col gap-1.5 border-t-hairline border-hair pt-2.5">
          <span className="text-note font-medium text-fg2">
            {t('general.sandbox.status.checks')}
          </span>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1">
            {checkKeys.map((key) => {
              const ok = Boolean(capability.checks[key])
              return (
                <li key={key} className="flex items-center gap-1.5 text-note text-muted">
                  {ok ? (
                    <Check aria-hidden className="size-3 shrink-0 text-ok" />
                  ) : (
                    <X aria-hidden className="size-3 shrink-0 text-faint" />
                  )}
                  <span>{t(`general.sandbox.check.${key}`)}</span>
                  <span className="sr-only">
                    {ok ? t('general.sandbox.status.yes') : t('general.sandbox.status.no')}
                  </span>
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        // 平台尚未实现命令沙箱（M6-05）：不展示 Windows 专属的四项检查，说明实际行为
        <p className="border-t-hairline border-hair pt-2.5 text-note text-warn">
          {t('general.sandbox.status.unsupportedPlatform')}
        </p>
      )}
      <p className="text-note text-faint">{t('general.sandbox.capabilityNote')}</p>
    </div>
  )
}

export function SandboxSettings() {
  const { t } = useTranslation('settings')
  const profile = useSessionStore((s) => s.settings?.sandboxProfile ?? DEFAULT_SANDBOX_PROFILE)
  const network = useSessionStore((s) => s.settings?.sandboxNetwork ?? DEFAULT_SANDBOX_NETWORK)
  const unavailable = useSessionStore(
    (s) => s.settings?.sandboxUnavailable ?? DEFAULT_SANDBOX_UNAVAILABLE,
  )
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const sandboxStatus = useSessionStore((s) => s.sandboxStatus)
  const { value: statusData, failed } = useSettingsData('settings:sandbox-status', async () => {
    const parsed = SandboxStatusSchema.safeParse(await sandboxStatus())
    return parsed.success ? parsed.data : undefined
  })
  const status: SandboxStatus | 'loading' | 'failed' = statusData ?? (failed ? 'failed' : 'loading')

  const mechanism = status === 'loading' || status === 'failed' ? undefined : status.mechanism

  return (
    <SettingsGroup
      icon={<ShieldCheck />}
      title={t('general.sandbox.title')}
      description={t('general.sandbox.description')}
    >
      <Field
        label={t('general.sandbox.profile.label')}
        hint={`${t('general.sandbox.profile.hint')} ${t(`general.sandbox.profile.${profile}.hint`)}`}
      >
        <SegmentedControl
          label={t('general.sandbox.profile.label')}
          value={profile}
          options={PROFILE_OPTIONS.map((value) => ({
            value,
            label: t(`general.sandbox.profile.${value}`),
          }))}
          onChange={(next) => void updateSettings({ sandboxProfile: next })}
        />
      </Field>
      <Field
        label={t('general.sandbox.network.label')}
        hint={t(
          mechanism === 'appcontainer'
            ? 'general.sandbox.network.hintAppContainer'
            : mechanism === 'seatbelt'
              ? 'general.sandbox.network.hintSeatbelt'
              : mechanism === 'landlock'
                ? 'general.sandbox.network.hintLandlock'
                : 'general.sandbox.network.hintRestricted',
        )}
      >
        <SegmentedControl
          label={t('general.sandbox.network.label')}
          value={network}
          options={NETWORK_OPTIONS.map((value) => ({
            value,
            label: t(`general.sandbox.network.${value}`),
          }))}
          onChange={(next) => void updateSettings({ sandboxNetwork: next })}
        />
      </Field>
      {network === 'allowlist' && <AllowlistDomainsField />}
      <Field
        label={t('general.sandbox.unavailable.label')}
        hint={t('general.sandbox.unavailable.hint')}
      >
        <SegmentedControl
          label={t('general.sandbox.unavailable.label')}
          value={unavailable}
          options={UNAVAILABLE_OPTIONS.map((value) => ({
            value,
            label: t(`general.sandbox.unavailable.${value}`),
          }))}
          onChange={(next) => void updateSettings({ sandboxUnavailable: next })}
        />
      </Field>
      <CapabilityPanel status={status} />
    </SettingsGroup>
  )
}

function AllowlistDomainsField() {
  const { t } = useTranslation('settings')
  const domains = useSessionStore((s) => s.settings?.sandboxAllowedDomains) ?? []
  const updateSettings = useSessionStore((s) => s.updateSettings)

  const togglePreset = (id: SandboxDomainPresetId) => {
    const presetDomains = SANDBOX_DOMAIN_PRESETS[id]
    const allPresent = presetDomains.every((d) => domains.includes(d))
    const next = allPresent
      ? domains.filter((d) => !presetDomains.includes(d))
      : [...new Set([...domains, ...presetDomains])]
    void updateSettings({ sandboxAllowedDomains: next })
  }

  return (
    <Field label={t('general.sandbox.allowlist.label')} hint={t('general.sandbox.allowlist.hint')}>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-1.5">
          {PRESET_IDS.map((id) => {
            const active = SANDBOX_DOMAIN_PRESETS[id].every((d) => domains.includes(d))
            return (
              <button
                key={id}
                type="button"
                aria-pressed={active}
                onClick={() => togglePreset(id)}
                className={cn(
                  'rounded-item border px-2 py-0.5 text-note transition-colors',
                  active
                    ? 'border-ink bg-ink text-ink-fg'
                    : 'border-line bg-paper text-fg2 hover:bg-hover',
                )}
              >
                {id}
              </button>
            )
          })}
        </div>
        <textarea
          rows={3}
          aria-label={t('general.sandbox.allowlist.label')}
          placeholder={t('general.sandbox.allowlist.placeholder')}
          value={domains.join('\n')}
          onChange={(e) => {
            const list = e.target.value
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line !== '')
            void updateSettings({ sandboxAllowedDomains: list })
          }}
          className="w-full rounded-item bg-paper px-2.5 py-1.5 font-mono text-note text-fg shadow-field outline-none"
        />
      </div>
    </Field>
  )
}
