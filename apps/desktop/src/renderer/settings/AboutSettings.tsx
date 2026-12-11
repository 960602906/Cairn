/**
 * 关于页（M5-01）：产品说明、当前功能优势，以及版本与合规信息。
 *
 * 数据只来自主进程的 `app.info`；不显示用户目录、凭据或项目内容。读取失败时由 store 的统一错误条
 * 提示，版本占位保持简洁。
 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FileArchive, Info, ScrollText, ShieldCheck, Sparkles } from 'lucide-react'
import { useSessionStore } from '../store-context.js'
import { GplSourceDialog, PrivacyDialog } from '../onboarding/LegalDialogs.js'
import { WelcomeDialog } from '../onboarding/WelcomeDialog.js'
import { Button } from '../ui/index.js'
import { DiagnosticsExportDialog } from './DiagnosticsExportDialog.js'
import { Field, SettingsGroup } from './Field.js'
import { LicensesDialog } from './LicensesDialog.js'
import { SettingsHeader } from './SettingsPage.js'

const PRODUCT_HIGHLIGHT_KEYS = [
  'about.product.items.localFirst',
  'about.product.items.controlled',
  'about.product.items.reviewable',
  'about.product.items.multiModel',
  'about.product.items.extensible',
  'about.product.items.memory',
  'about.product.items.observable',
  'about.product.items.slashCommands',
] as const

export function AboutSettings() {
  const { t } = useTranslation('settings')
  const info = useSessionStore((s) => s.appInfo)
  const loadAppInfo = useSessionStore((s) => s.loadAppInfo)
  const onDiagnosticsExportRequested = useSessionStore((s) => s.onDiagnosticsExportRequested)
  const [licensesOpen, setLicensesOpen] = useState(false)
  const [welcomeOpen, setWelcomeOpen] = useState(false)
  const [privacyOpen, setPrivacyOpen] = useState(false)
  const [gplOpen, setGplOpen] = useState(false)
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false)

  useEffect(() => {
    if (!info) void loadAppInfo()
  }, [info, loadAppInfo])

  useEffect(
    () => onDiagnosticsExportRequested(() => setDiagnosticsOpen(true)),
    [onDiagnosticsExportRequested],
  )

  const versionLabel = info
    ? t('about.product.version', { version: info.version })
    : t('about.product.versionLoading')

  return (
    <>
      <SettingsHeader
        icon={<Info />}
        title={t('section.about.title')}
        description={t('section.about.description')}
      />
      <SettingsGroup
        icon={<Sparkles />}
        title={t('about.product.title')}
        description={t('about.product.lead')}
      >
        <p
          className="font-mono text-note leading-none [font-variant-ligatures:none] text-fg2"
          aria-live="polite"
        >
          {versionLabel}
        </p>
        <ul className="flex list-disc flex-col gap-2 pl-5 text-ui leading-relaxed text-fg2 marker:text-muted">
          {PRODUCT_HIGHLIGHT_KEYS.map((key) => (
            <li key={key}>{t(key)}</li>
          ))}
        </ul>
      </SettingsGroup>
      <SettingsGroup
        icon={<ShieldCheck />}
        title={t('about.legal.title')}
        description={t('about.legal.description')}
      >
        <Field label={t('about.legal.welcome')}>
          <Button size="sm" variant="secondary" onClick={() => setWelcomeOpen(true)}>
            <ShieldCheck aria-hidden />
            {t('about.legal.welcomeOpen')}
          </Button>
        </Field>
        <Field label={t('about.legal.privacy')}>
          <Button size="sm" variant="secondary" onClick={() => setPrivacyOpen(true)}>
            <ScrollText aria-hidden />
            {t('about.legal.privacyOpen')}
          </Button>
        </Field>
        <Field label={t('about.legal.gpl')}>
          <Button size="sm" variant="secondary" onClick={() => setGplOpen(true)}>
            <ScrollText aria-hidden />
            {t('about.legal.gplOpen')}
          </Button>
        </Field>
        <Field label={t('about.licenses.label')}>
          <Button size="sm" variant="secondary" onClick={() => setLicensesOpen(true)}>
            <ScrollText aria-hidden />
            {t('about.licenses.open')}
          </Button>
        </Field>
      </SettingsGroup>
      <SettingsGroup title={t('about.localData.title')}>
        <p className="text-ui leading-relaxed text-fg2">{t('about.localData.description')}</p>
        <Field label={t('about.diagnostics.label')} hint={t('about.diagnostics.hint')}>
          <Button size="sm" variant="secondary" onClick={() => setDiagnosticsOpen(true)}>
            <FileArchive aria-hidden />
            {t('about.diagnostics.open')}
          </Button>
        </Field>
        {info && <p className="text-note text-muted">{info.copyright}</p>}
      </SettingsGroup>
      <LicensesDialog open={licensesOpen} onOpenChange={setLicensesOpen} />
      <DiagnosticsExportDialog open={diagnosticsOpen} onOpenChange={setDiagnosticsOpen} />
      <WelcomeDialog open={welcomeOpen} onOpenChange={setWelcomeOpen} review />
      <PrivacyDialog open={privacyOpen} onOpenChange={setPrivacyOpen} />
      <GplSourceDialog open={gplOpen} onOpenChange={setGplOpen} />
    </>
  )
}
