/**
 * 设置页“通用与外观”（M2-09）：主题、界面语言、默认 Shell、全局指令。
 *
 * - 主题与语言选择后立即生效并保存（语言先切换界面，再保存；保存失败时界面保持新语言，错误由 store 显示）。
 * - 默认 Shell：显示自动选择会用哪个 shell（主进程探测）；Windows 上可以改为 cmd。
 * - 目标判定模型：目标模式每轮结束后的独立判定使用哪个模型；默认跟随会话模型。
 * - 目标 token 预算：新建目标的累计 token 上限；不限制时只受轮次与活动时长约束。
 * - 全局指令（`Settings.instructions`）：加入每个会话的系统提示词；改动后点“保存”，可以还原。
 */
import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Languages, MessageSquareText, Palette } from 'lucide-react'
import { switchLocale } from '../locale.js'
import { SUPPORTED_LOCALES, type Locale } from '@cairn/i18n'
import {
  EXTERNAL_TERMINAL_COMMAND_MAX_LENGTH,
  INSTRUCTIONS_MAX_LENGTH,
  type ExternalTerminalInfo,
  type ExternalTerminalPreset,
  type ModelRef,
  type ShellPreference,
} from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { Button, cn, SegmentedControl, Switch } from '../ui/index.js'
import { Field, inputClass, selectClass, SettingsGroup, ToggleRow } from './Field.js'
import { formatTokens } from './providers-model.js'
import { useSettingsData } from './settings-data-cache.js'
import { SandboxSettings } from './SandboxSettings.js'
import { SettingsHeader } from './SettingsPage.js'
import { ThemeSection } from './ThemeSection.js'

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
        <p className="pt-1 font-mono text-[13px] [font-variant-ligatures:none] text-fg">
          {t('general.shell.auto', { shell: detected })}
        </p>
      )}
    </Field>
  )
}

function ExternalTerminalField() {
  const { t } = useTranslation('settings')
  const selectId = useId()
  const commandId = useId()
  const terminalOptions = useSessionStore((s) => s.terminalOptions)
  const preference = useSessionStore((s) => s.settings?.externalTerminal ?? 'auto')
  const savedCommand = useSessionStore((s) => s.settings?.externalTerminalCommand ?? '')
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const { value, failed } = useSettingsData('settings:terminal-options', terminalOptions)
  const [commandDraft, setCommandDraft] = useState(savedCommand)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    setCommandDraft(savedCommand)
  }, [savedCommand])

  const info: ExternalTerminalInfo | 'loading' | 'failed' = value ?? (failed ? 'failed' : 'loading')

  const detected =
    info === 'loading'
      ? t('general.terminal.detecting')
      : info === 'failed' || !info.detected
        ? t('general.terminal.unknown')
        : info.detected

  const options =
    typeof info === 'object' && Array.isArray(info.options)
      ? info.options
      : ([
          { id: 'auto', label: 'auto', available: true },
          { id: 'custom', label: 'custom', available: true },
        ] as const)

  const commandDirty = commandDraft !== savedCommand

  const saveCommand = async () => {
    setSaving(true)
    const trimmed = commandDraft.trim()
    await updateSettings({ externalTerminalCommand: trimmed === '' ? null : trimmed })
    setSaving(false)
  }

  return (
    <>
      <Field
        label={t('general.terminal.label')}
        labelFor={selectId}
        hint={t('general.terminal.hint')}
      >
        <select
          id={selectId}
          value={preference}
          onChange={(event) =>
            void updateSettings({
              externalTerminal: event.target.value as ExternalTerminalPreset,
            })
          }
          className={selectClass}
        >
          {options.map((option) => (
            <option key={option.id} value={option.id}>
              {option.id === 'auto'
                ? t('general.terminal.auto', { terminal: detected })
                : option.id === 'custom'
                  ? t('general.terminal.custom')
                  : option.available
                    ? option.label
                    : t('general.terminal.unavailable', { label: option.label })}
            </option>
          ))}
        </select>
      </Field>
      {preference === 'custom' && (
        <Field
          label={t('general.terminal.commandLabel')}
          labelFor={commandId}
          hint={t('general.terminal.commandHint')}
        >
          <div className="flex flex-col gap-2">
            <input
              id={commandId}
              type="text"
              value={commandDraft}
              maxLength={EXTERNAL_TERMINAL_COMMAND_MAX_LENGTH}
              placeholder={t('general.terminal.commandPlaceholder')}
              onChange={(event) => setCommandDraft(event.target.value)}
              className={cn(inputClass, 'font-mono text-[13px] [font-variant-ligatures:none]')}
            />
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={!commandDirty || saving}
                onClick={() => void saveCommand()}
              >
                {t('general.terminal.save')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={!commandDirty || saving}
                onClick={() => setCommandDraft(savedCommand)}
              >
                {t('general.terminal.reset')}
              </Button>
            </div>
          </div>
        </Field>
      )}
    </>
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

const GOAL_TOKEN_BUDGETS: readonly number[] = [
  100_000, 500_000, 1_000_000, 2_000_000, 5_000_000, 10_000_000,
]

function GoalTokenBudgetField() {
  const { t } = useTranslation('settings')
  const id = useId()
  const saved = useSessionStore((s) => s.settings?.goalTokenBudget)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  // 通过 IPC 写入的任意预算也要能显示出来，不静默退回“不限制”。
  const values = [...GOAL_TOKEN_BUDGETS]
  if (saved !== undefined && !values.includes(saved)) values.push(saved)
  values.sort((a, b) => a - b)

  return (
    <Field
      label={t('general.goalTokenBudget.label')}
      labelFor={id}
      hint={t('general.goalTokenBudget.hint')}
    >
      <select
        id={id}
        className={selectClass}
        value={saved === undefined ? '' : String(saved)}
        onChange={(event) => {
          const chosen = event.target.value
          void updateSettings({ goalTokenBudget: chosen === '' ? null : Number(chosen) })
        }}
      >
        <option value="">{t('general.goalTokenBudget.none')}</option>
        {values.map((value) => (
          <option key={value} value={value}>
            {formatTokens(value)}
          </option>
        ))}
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
        className={cn(inputClass, 'h-auto min-h-28 resize-y py-2 text-[13px] leading-relaxed')}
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
  const agentAutoMemory = useSessionStore((s) => s.settings?.agentAutoMemory === true)
  const gitGravatars = useSessionStore((s) => s.settings?.gitGravatars === true)
  const hardwareAcceleration = useSessionStore((s) => s.settings?.hardwareAcceleration !== false)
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
        <ExternalTerminalField />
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
          title={t('general.agentAutoMemory.label')}
          hint={t('general.agentAutoMemory.hint')}
        >
          <Switch
            checked={agentAutoMemory}
            aria-label={t('general.agentAutoMemory.label')}
            onCheckedChange={(checked) => void updateSettings({ agentAutoMemory: checked })}
          />
        </ToggleRow>
        <JudgeModelField />
        <GoalTokenBudgetField />
        <InstructionsField />
      </SettingsGroup>
      <SandboxSettings />
    </>
  )
}
