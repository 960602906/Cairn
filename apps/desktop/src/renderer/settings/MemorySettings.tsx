/**
 * 设置页“记忆”（M7-04，ADR-0019）：列出全部记忆，按范围分组，支持搜索、编辑与删除。
 *
 * - 数据来自 `memory.list`，改动后重新读取；Agent 读取记忆走内部查询，与这里无关。
 * - 已生效的条目会注入之后的对话；待确认的条目由会话里的提议卡片处理，这里可以直接删除。
 * - 空状态与“没有匹配”分开显示，避免搜索无结果时误以为还没有记忆。
 */
import { Brain } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MemoryScope } from '@cairn/protocol'
import { useSessionStore } from '../store-context.js'
import { MemoryEntryCard } from '../MemoryEntryCard.js'
import { MemorySpine } from '../memory-visuals.js'
import { Button, SearchInput, Spinner, Switch } from '../ui/index.js'
import { inputClass, selectClass, SettingsCard, SettingsEmpty, ToggleRow } from './Field.js'
import { SettingsHeader } from './SettingsPage.js'
import { useSettingsData } from './settings-data-cache.js'

const SCOPE_ORDER: readonly MemoryScope[] = ['session', 'project', 'global']

export function MemorySettings() {
  const { t } = useTranslation('settings')
  const { t: ts } = useTranslation('session')
  const listMemories = useSessionStore((s) => s.listMemories)
  const createMemory = useSessionStore((s) => s.createMemory)
  const projects = useSessionStore((s) => s.projects)
  const settings = useSessionStore((s) => s.settings)
  const updateSettings = useSessionStore((s) => s.updateSettings)
  const generateFromChat = settings?.generateFromChat !== false
  const allowSensitiveMemory = settings?.allowSensitiveMemory === true
  const agentAutoMemory = settings?.agentAutoMemory === true
  const { value: entries, failed, reload: load } = useSettingsData('settings:memory', listMemories)
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [scope, setScope] = useState<'project' | 'global'>('global')
  const [projectId, setProjectId] = useState('')
  const [content, setContent] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string>()
  const effectiveProjectId = projectId === '' ? (projects[0]?.projectId ?? '') : projectId
  const canCreate =
    content.trim() !== '' && (scope === 'global' || effectiveProjectId !== '') && !busy

  const save = async () => {
    const text = content.trim()
    setBusy(true)
    const saved = await createMemory({
      scope,
      content: text,
      ...(scope === 'project' ? { projectId: effectiveProjectId } : {}),
    })
    setBusy(false)
    if (saved === undefined) {
      setMessage(t('section.memory.createFailed'))
      return
    }
    setContent('')
    setCreating(false)
    setMessage(t('section.memory.created'))
    await load()
  }

  const normalized = query.trim().toLocaleLowerCase()
  const all = entries ?? []
  const visible =
    normalized === ''
      ? all
      : all.filter((entry) =>
          `${entry.content} ${entry.sourceAgentId ?? ''}`.toLocaleLowerCase().includes(normalized),
        )

  return (
    <>
      <SettingsHeader
        icon={<Brain />}
        title={t('section.memory.title')}
        description={t('section.memory.description')}
      />
      <SettingsCard>
        <ToggleRow
          title={t('section.memory.generateFromChat.label')}
          hint={t('section.memory.generateFromChat.hint')}
        >
          <Switch
            checked={generateFromChat}
            aria-label={t('section.memory.generateFromChat.label')}
            onCheckedChange={(checked) => void updateSettings({ generateFromChat: checked })}
          />
        </ToggleRow>
        <ToggleRow
          title={t('section.memory.agentAutoMemory.label')}
          hint={t('section.memory.agentAutoMemory.hint')}
        >
          <Switch
            checked={agentAutoMemory}
            aria-label={t('section.memory.agentAutoMemory.label')}
            onCheckedChange={(checked) => void updateSettings({ agentAutoMemory: checked })}
          />
        </ToggleRow>
        <ToggleRow
          title={t('section.memory.allowSensitiveMemory.label')}
          hint={t('section.memory.allowSensitiveMemory.hint')}
        >
          <Switch
            checked={allowSensitiveMemory}
            aria-label={t('section.memory.allowSensitiveMemory.label')}
            onCheckedChange={(checked) => void updateSettings({ allowSensitiveMemory: checked })}
          />
        </ToggleRow>
      </SettingsCard>
      <div className="flex items-center justify-between gap-3">
        <p className="text-note text-muted">{t('section.memory.hint')}</p>
        <Button
          size="sm"
          onClick={() => {
            setCreating((value) => !value)
            setMessage(undefined)
          }}
        >
          {creating ? t('section.memory.cancel') : t('section.memory.create')}
        </Button>
      </div>

      {creating && (
        <SettingsCard className="gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex flex-col gap-1">
              <span className="text-note text-fg2">{t('section.memory.scope')}</span>
              <select
                aria-label={t('section.memory.scope')}
                className={selectClass}
                value={scope}
                onChange={(event) =>
                  setScope(event.target.value === 'project' ? 'project' : 'global')
                }
              >
                <option value="global">{ts('memory.scope.global')}</option>
                <option value="project">{ts('memory.scope.project')}</option>
              </select>
            </label>
            {scope === 'project' && (
              <label className="flex flex-col gap-1">
                <span className="text-note text-fg2">{t('section.memory.project')}</span>
                <select
                  aria-label={t('section.memory.project')}
                  className={selectClass}
                  value={effectiveProjectId}
                  onChange={(event) => setProjectId(event.target.value)}
                >
                  {projects.map((project) => (
                    <option key={project.projectId} value={project.projectId}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </div>
          {scope === 'project' && projects.length === 0 && (
            <p className="text-note text-warn">{t('section.memory.noProjects')}</p>
          )}
          <textarea
            aria-label={t('section.memory.content')}
            className={`${inputClass} min-h-24 resize-y`}
            placeholder={t('section.memory.contentPlaceholder')}
            value={content}
            onChange={(event) => setContent(event.target.value)}
          />
          <div className="flex items-center justify-end gap-2">
            {message !== undefined && (
              <p role="status" className="mr-auto text-note text-muted">
                {message}
              </p>
            )}
            <Button size="sm" disabled={busy} onClick={() => setCreating(false)}>
              {t('section.memory.cancel')}
            </Button>
            <Button variant="primary" size="sm" disabled={!canCreate} onClick={() => void save()}>
              {t('section.memory.save')}
            </Button>
          </div>
        </SettingsCard>
      )}

      {message !== undefined && !creating && (
        <p role="status" className="text-note text-muted">
          {message}
        </p>
      )}

      <div className="flex items-center gap-2">
        <SearchInput
          value={query}
          onValueChange={setQuery}
          label={ts('memory.manage.search')}
          placeholder={ts('memory.manage.search')}
          inputClassName={inputClass}
        />
      </div>

      {failed && (
        <div role="alert" className="flex items-center gap-3 rounded-card bg-danger-soft px-4 py-3">
          <p className="min-w-0 flex-1 text-ui text-fg">{ts('memory.manage.loadFailed')}</p>
          <Button size="sm" onClick={() => void load()}>
            {ts('memory.manage.retry')}
          </Button>
        </div>
      )}

      {entries === undefined && !failed && (
        <div className="flex items-center justify-center py-10 text-muted">
          <Spinner className="size-4" />
        </div>
      )}

      {entries !== undefined && entries.length === 0 && (
        <SettingsEmpty
          icon={<Brain />}
          title={ts('memory.manage.empty')}
          description={ts('memory.manage.emptyHint')}
        />
      )}

      {entries !== undefined && entries.length > 0 && visible.length === 0 && (
        <SettingsCard className="items-center gap-2 py-8 text-center">
          <p className="text-note text-muted">{ts('memory.manage.noResults')}</p>
        </SettingsCard>
      )}

      {SCOPE_ORDER.map((scope) => {
        const group = visible.filter((entry) => entry.scope === scope)
        if (group.length === 0) return null
        return (
          <section
            key={scope}
            aria-label={ts(`memory.scope.${scope}`)}
            className="flex flex-col gap-2"
          >
            <h3 className="flex items-center gap-2 text-ui font-medium text-fg2">
              <MemorySpine scope={scope} className="h-3.5 w-[2px]" />
              {ts(`memory.scope.${scope}`)}
              <span className="ml-auto text-note font-normal text-muted">{group.length}</span>
            </h3>
            {group.map((entry) => (
              <MemoryEntryCard
                key={entry.memoryId}
                entry={entry}
                editable
                onChanged={() => void load()}
              />
            ))}
          </section>
        )
      })}
    </>
  )
}
