/**
 * 设置页“通用与外观”（M2-09）：主题、界面语言、默认 Shell、全局指令。
 *
 * - 主题与语言选择后立即生效并保存（语言先切换界面，再保存；保存失败时界面保持新语言，错误由 store 显示）。
 * - 默认 Shell：显示自动选择会用哪个 shell（主进程探测）；Windows 上可以改为 cmd。
 * - 目标判定模型：目标模式每轮结束后的独立判定使用哪个模型；默认跟随会话模型。
 * - 全局指令（`Settings.instructions`）：加入每个会话的系统提示词；改动后点“保存”，可以还原。
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Languages, MessageSquareText, Palette } from 'lucide-react'
import { switchLocale } from '../locale.js'
import { SUPPORTED_LOCALES, type Locale } from '@cairn/i18n'
import { INSTRUCTIONS_MAX_LENGTH, type ModelRef, type ShellPreference } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { Button, cn, SegmentedControl, Switch } from '../ui/index.js'
import { Field, inputClass, selectClass, SettingsGroup, ToggleRow } from './Field.js'
import { useSettingsData } from './settings-data-cache.js'
import { SettingsHeader } from './SettingsPage.js'
import { ThemeSection } from './ThemeSection.js'
import { WebSearchSettings } from './WebSearchSettings.js'

function ShellField() {
  const { t } = useTranslation('settings')
  const shellOptions = useSessionStore((s) => s.shellOptions)
  const preference = useSessionStore((s) => s.settings?.shell ?? 'auto')
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const { value, failed } = useSettingsData('settings:shell-options', shellOptions)
  const info: { detected: string; options: readonly ShellPreference[] } | 'loading' | 'failed' =
    value ?? (failed ? 'failed' : 'loading')

  const detected =
    info === 'loading'
      ? t('general.shell.detecting')
      : info === 'failed'
        ? t('general.shell.unknown')
        : info.detected
  const options = typeof info === 'object' ? info.options : (['auto'] as const)

  return (
    <Field
      label={t('general.shell.label')}
      hint={t(options.includes('cmd') ? 'general.shell.hintWindows' : 'general.shell.hint')}
    >
      {options.length > 1 ? (
        <SegmentedControl
          label={t('general.shell.label')}
          value={preference}
          options={options.map((value) => ({
            value,
            label:
              value === 'auto'
                ? t('general.shell.auto', { shell: detected })
                : t('general.shell.cmd'),
          }))}
          onChange={(shell) => void updateSettings({ shell })}
        />
      ) : (
        <p className="pt-1 font-mono text-ui [font-variant-ligatures:none] text-fg">
          {t('general.shell.auto', { shell: detected })}
        </p>
      )}
    </Field>
  )
}

function JudgeModelField() {
  const { t } = useTranslation('settings')
  const id = useId()
  const providers = useSessionStore((s) => s.settings?.providers) ?? []
  const saved = useSessionStore((s) => s.settings?.goalJudgeModel)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const value = saved ? JSON.stringify(saved) : ''

  return (
    <Field
      label={t('general.goalJudgeModel.label')}
      labelFor={id}
      hint={t('general.goalJudgeModel.hint')}
    >
      <select
        id={id}
        className={selectClass}
        value={value}
        onChange={(event) => {
          const chosen = event.target.value
          void updateSettings({
            goalJudgeModel: chosen === '' ? null : (JSON.parse(chosen) as ModelRef),
          })
        }}
      >
        <option value="">{t('general.goalJudgeModel.followSession')}</option>
        {providers.map((provider) => {
          const models = provider.models.filter((model) => model.enabled !== false)
          if (models.length === 0) return null
          return (
            <optgroup key={provider.id} label={provider.displayName}>
              {models.map((model) => (
                <option
                  key={model.id}
                  value={JSON.stringify({ providerId: provider.id, modelId: model.id })}
                >
                  {model.displayName ?? model.id}
                </option>
              ))}
            </optgroup>
          )
        })}
      </select>
    </Field>
  )
}

function InstructionsField() {
  const { t } = useTranslation('settings')
  const id = useId()
  const saved = useSessionStore((s) => s.settings?.instructions ?? '')
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const [draft, setDraft] = useState(saved)
  const [busy, setBusy] = useState(false)
  const dirty = draft !== saved

  // 设置从别处更新（或第一次读到）时，没有未保存的修改就跟着变
  const [base, setBase] = useState(saved)
  if (base !== saved) {
    setBase(saved)
    if (draft === base) setDraft(saved)
  }

  const save = async () => {
    setBusy(true)
    const next = await updateSettings({ instructions: draft.trim() === '' ? null : draft })
    setBusy(false)
    // 只有空白时保存为清除
    if (next) setDraft(next.instructions ?? '')
  }

  return (
    <Field
      label={t('general.instructions.label')}
      labelFor={id}
      hint={t('general.instructions.hint')}
    >
      <textarea
        id={id}
        value={draft}
        maxLength={INSTRUCTIONS_MAX_LENGTH}
        rows={5}
        placeholder={t('general.instructions.placeholder')}
        onChange={(e) => setDraft(e.target.value)}
        className={cn(inputClass, 'h-auto min-h-28 resize-y py-2 text-ui leading-relaxed')}
      />
      <div className="mt-2 flex items-center gap-2">
        <span className="tabular text-note text-faint">
          {t('general.instructions.count', {
            count: draft.length,
            max: INSTRUCTIONS_MAX_LENGTH,
          })}
        </span>
        <span className="flex-1" />
        {dirty && (
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setDraft(saved)}>
              {t('general.instructions.reset')}
            </Button>
            <Button variant="primary" size="sm" disabled={busy} onClick={() => void save()}>
              {t('general.instructions.save')}
            </Button>
          </>
        )}
      </div>
    </Field>
  )
}

export function GeneralSettings() {
  const { t, i18n } = useTranslation('settings')
  const { t: tc } = useTranslation()
  const sessionBrief = useSessionStore((s) => s.settings?.sessionBrief !== false)
  const promptSuggestions = useSessionStore((s) => s.settings?.promptSuggestions !== false)
  const gitGravatars = useSessionStore((s) => s.settings?.gitGravatars === true)
  const hardwareAcceleration = useSessionStore((s) => s.settings?.hardwareAcceleration !== false)
  const lspAutoStartOnEdit = useSessionStore((s) => s.settings?.lspAutoStartOnEdit === true)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const loadSettings = useSessionStore((s) => s.loadSettings)
  const loaded = useSessionStore((s) => s.settings !== undefined)

  useEffect(() => {
    if (!loaded) void loadSettings()
  }, [loaded, loadSettings])

  const changeLocale = (locale: Locale) => {
    void switchLocale(i18n, locale)
    void updateSettings({ locale })
  }

  return (
    <>
      <SettingsHeader
        icon={<Palette />}
        title={t('section.general.title')}
        description={t('section.general.description')}
      />
      <SettingsGroup
        icon={<Palette />}
        title={t('general.appearance.title')}
        description={t('general.appearance.description')}
      >
        <ThemeSection />
      </SettingsGroup>
      <SettingsGroup
        icon={<Languages />}
        title={t('general.language.title')}
        description={t('general.language.description')}
      >
        <Field label={t('general.language.label')}>
          <SegmentedControl
            label={t('general.language.label')}
            value={i18n.language as Locale}
            options={SUPPORTED_LOCALES.map((value) => ({
              value,
              label: <span lang={value}>{tc(`language.${value}`)}</span>,
            }))}
            onChange={changeLocale}
          />
        </Field>
        <ShellField />
        <ToggleRow title={t('general.gitGravatars.label')} hint={t('general.gitGravatars.hint')}>
          <Switch
            checked={gitGravatars}
            aria-label={t('general.gitGravatars.label')}
            onCheckedChange={(checked) => void updateSettings({ gitGravatars: checked })}
          />
        </ToggleRow>
      </SettingsGroup>
      <SettingsGroup
        icon={<MessageSquareText />}
        title={t('general.behavior.title')}
        description={t('general.behavior.description')}
      >
        <ToggleRow title={t('general.sessionBrief.label')} hint={t('general.sessionBrief.hint')}>
          <Switch
            checked={sessionBrief}
            aria-label={t('general.sessionBrief.label')}
            onCheckedChange={(checked) => void updateSettings({ sessionBrief: checked })}
          />
        </ToggleRow>
        <ToggleRow
          title={t('general.promptSuggestions.label')}
          hint={t('general.promptSuggestions.hint')}
        >
          <Switch
            checked={promptSuggestions}
            aria-label={t('general.promptSuggestions.label')}
            onCheckedChange={(checked) => void updateSettings({ promptSuggestions: checked })}
          />
        </ToggleRow>
        <ToggleRow
          title={t('general.hardwareAcceleration.label')}
          hint={t('general.hardwareAcceleration.hint')}
        >
          <Switch
            checked={hardwareAcceleration}
            aria-label={t('general.hardwareAcceleration.label')}
            onCheckedChange={(checked) => void updateSettings({ hardwareAcceleration: checked })}
          />
        </ToggleRow>
        <ToggleRow
          title={t('general.lspAutoStartOnEdit.label')}
          hint={t('general.lspAutoStartOnEdit.hint')}
        >
          <Switch
            checked={lspAutoStartOnEdit}
            aria-label={t('general.lspAutoStartOnEdit.label')}
            onCheckedChange={(checked) => void updateSettings({ lspAutoStartOnEdit: checked })}
          />
        </ToggleRow>
        <JudgeModelField />
        <InstructionsField />
      </SettingsGroup>
      <WebSearchSettings />
    </>
  )
}
