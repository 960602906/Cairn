/** 团队模板编辑器的问题列表与各表单分组（基本信息 / 成员 / 协作模式）。 */
import {
  AlertCircle,
  FileText,
  Plus,
  Trash2,
  TriangleAlert,
  UsersRound,
  Workflow,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import {
  TEAM_MAX_MEMBERS,
  TEAM_MAX_PIPELINE_STAGES,
  TEAM_MAX_REVIEW_ROUNDS,
  type AgentSummary,
  type TeamDraftFields,
  type TeamValidationIssue,
  type TeamValidationResult,
} from '@cairn/protocol'
import { agentName, resolveAgentName } from '../agents/model.js'
import { inputClass, selectClass, SettingsGroup } from '../settings/Field.js'
import { Badge, Button, cn, IconButton, SegmentedControl } from '../ui/index.js'
import {
  appendStage,
  coordinatorCandidates,
  memberCandidates,
  referencedAgents,
  removeStage,
  seedPipeline,
  setStageDependencies,
  stageDependencyOptions,
  TEAM_PATTERNS,
  teamIssues,
  toggleMember,
  type TeamSection,
} from './model.js'

/** 校验问题列表：错误与警告分别用红色 / 黄色显示，消息按 code 翻译。 */
export function IssueList({
  issues,
  tone,
}: {
  readonly issues: readonly TeamValidationIssue[]
  readonly tone: 'error' | 'warn'
}) {
  const { t } = useTranslation('teams')
  if (issues.length === 0) return null
  return (
    <ul
      aria-label={t(tone === 'error' ? 'issues.errors' : 'issues.warnings')}
      className={cn(
        'flex flex-col gap-1.5 rounded-card px-3.5 py-2.5 text-note',
        tone === 'error' ? 'bg-warn-soft text-warn' : 'bg-sunk text-muted',
      )}
    >
      {issues.map((issue, index) => {
        const key = `issue.${issue.code}` as unknown as Parameters<typeof t>[0]
        return (
          <li key={`${issue.path}-${issue.code}-${index}`} className="flex items-start gap-1.5">
            {tone === 'error' ? (
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
            ) : (
              <TriangleAlert className="mt-0.5 size-3.5 shrink-0" />
            )}
            <span>{t(key, issue.params ?? {})}</span>
          </li>
        )
      })}
    </ul>
  )
}

export function TeamBasicSection({
  fields,
  validation,
  onChange,
}: {
  readonly fields: TeamDraftFields
  readonly validation: TeamValidationResult | undefined
  readonly onChange: (patch: Partial<TeamDraftFields>) => void
}) {
  const { t } = useTranslation('teams')
  const updateName = (language: 'zh-CN' | 'en-US', value: string) =>
    onChange({ name: { ...fields.name, [language]: value } })
  const updateDescription = (language: 'zh-CN' | 'en-US', value: string) =>
    onChange({ description: { ...fields.description, [language]: value } })
  return (
    <SettingsGroup
      icon={<FileText />}
      title={t('editor.basic.title')}
      description={t('editor.basic.description')}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-1 block text-[13px] text-fg2">{t('editor.basic.nameZh')}</span>
          <input
            className={inputClass}
            maxLength={200}
            value={fields.name['zh-CN'] ?? ''}
            onChange={(e) => updateName('zh-CN', e.target.value)}
          />
        </label>
        <label className="block">
          <span className="mb-1 block text-[13px] text-fg2">{t('editor.basic.nameEn')}</span>
          <input
            className={inputClass}
            maxLength={200}
            value={fields.name['en-US'] ?? ''}
            onChange={(e) => updateName('en-US', e.target.value)}
          />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-[13px] text-fg2">{t('editor.basic.descriptionZh')}</span>
          <textarea
            className={`${inputClass} min-h-20 resize-none py-2`}
            maxLength={200}
            value={fields.description['zh-CN'] ?? ''}
            onChange={(e) => updateDescription('zh-CN', e.target.value)}
          />
        </label>
        <label className="block sm:col-span-2">
          <span className="mb-1 block text-[13px] text-fg2">{t('editor.basic.descriptionEn')}</span>
          <textarea
            className={`${inputClass} min-h-20 resize-none py-2`}
            maxLength={200}
            value={fields.description['en-US'] ?? ''}
            onChange={(e) => updateDescription('en-US', e.target.value)}
          />
        </label>
      </div>
      <p className="text-note text-muted">{t('editor.basic.languageHint')}</p>
      <IssueList issues={teamIssues(validation, 'basic', 'errors')} tone="error" />
      <IssueList issues={teamIssues(validation, 'basic', 'warnings')} tone="warn" />
    </SettingsGroup>
  )
}

export function TeamMembersSection({
  fields,
  agents,
  validation,
  onChange,
}: {
  readonly fields: TeamDraftFields
  readonly agents: readonly AgentSummary[]
  readonly validation: TeamValidationResult | undefined
  readonly onChange: (patch: Partial<TeamDraftFields>) => void
}) {
  const { t, i18n } = useTranslation('teams')
  const nameOf = (agentId: string): string => resolveAgentName(agents, agentId, i18n.language)
  const coordinatorOptions = coordinatorCandidates(agents)
  const coordinator =
    fields.coordinator === ''
      ? undefined
      : agents.find((agent) => agent.agentId === fields.coordinator)
  const members = memberCandidates(agents, fields.coordinator)
  const referenced = referencedAgents(fields)
  const memberRows = [
    ...members.map((agent) => ({
      agentId: agent.agentId,
      name: agentName(agent, i18n.language),
      unavailable: false,
    })),
    ...referenced
      .filter(
        (agentId) =>
          agentId !== fields.coordinator && !members.some((agent) => agent.agentId === agentId),
      )
      .map((agentId) => ({ agentId, name: nameOf(agentId), unavailable: true })),
  ]

  return (
    <SettingsGroup
      icon={<UsersRound />}
      title={t('editor.members.title')}
      description={t('editor.members.description')}
    >
      <label className="block">
        <span className="mb-1 block text-[13px] text-fg2">{t('editor.members.coordinator')}</span>
        <select
          aria-label={t('editor.members.coordinator')}
          className={selectClass}
          value={fields.coordinator}
          onChange={(e) =>
            onChange({
              coordinator: e.target.value,
              members: fields.members.filter((member) => member !== e.target.value),
            })
          }
        >
          <option value="">{t('editor.members.chooseCoordinator')}</option>
          {fields.coordinator !== '' &&
            !coordinatorOptions.some((agent) => agent.agentId === fields.coordinator) && (
              <option value={fields.coordinator}>{nameOf(fields.coordinator)}</option>
            )}
          {coordinatorOptions.map((agent) => (
            <option key={agent.agentId} value={agent.agentId}>
              {agentName(agent, i18n.language)}
            </option>
          ))}
        </select>
      </label>
      <p className="text-note text-muted">{t('editor.members.coordinatorHint')}</p>
      {coordinator === undefined && agents.length > 0 && (
        <p className="text-note text-muted">{t('editor.members.noCoordinator')}</p>
      )}
      {agents.length === 0 && <p className="text-note text-warn">{t('editor.members.noAgents')}</p>}

      <div>
        <div className="mb-1 flex items-center justify-between gap-2">
          <span className="text-[13px] text-fg2">{t('editor.members.members')}</span>
          <span className="tabular text-note text-faint">
            {t('editor.members.count', { count: fields.members.length })}
          </span>
        </div>
        {memberRows.length === 0 ? (
          <p className="text-note text-muted">{t('editor.members.noMembers')}</p>
        ) : (
          <div className="grid gap-1.5 sm:grid-cols-2">
            {memberRows.map((row) => {
              const checked = fields.members.includes(row.agentId)
              return (
                <label
                  key={row.agentId}
                  className="flex items-center gap-2 rounded-item px-1.5 py-1 text-ui text-fg2 hover:bg-sunk"
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!checked && fields.members.length >= TEAM_MAX_MEMBERS}
                    onChange={() =>
                      onChange({ members: toggleMember(fields.members, row.agentId) })
                    }
                  />
                  <span className="min-w-0 flex-1 truncate">{row.name}</span>
                  {row.unavailable && (
                    <Badge shape="pill" size="md">
                      {t('editor.members.unavailable')}
                    </Badge>
                  )}
                </label>
              )
            })}
          </div>
        )}
      </div>
      <IssueList issues={teamIssues(validation, 'members', 'errors')} tone="error" />
      <IssueList issues={teamIssues(validation, 'members', 'warnings')} tone="warn" />
    </SettingsGroup>
  )
}

export function TeamPatternSection({
  fields,
  agents,
  validation,
  onChange,
}: {
  readonly fields: TeamDraftFields
  readonly agents: readonly AgentSummary[]
  readonly validation: TeamValidationResult | undefined
  readonly onChange: (patch: Partial<TeamDraftFields>) => void
}) {
  const { t, i18n } = useTranslation('teams')
  const nameOf = (agentId: string): string => resolveAgentName(agents, agentId, i18n.language)
  const referenced = referencedAgents(fields)
  const reviewLoop = fields.reviewLoop
  const stages = fields.pipeline ?? []
  const validationIssues = (section: TeamSection, kind: 'errors' | 'warnings') =>
    teamIssues(validation, section, kind)

  const changeReview = (patch: Partial<NonNullable<TeamDraftFields['reviewLoop']>>) => {
    if (reviewLoop === undefined) return
    onChange({ reviewLoop: { ...reviewLoop, ...patch } })
  }

  const selectReviewAgent = (role: 'maker' | 'checker', agentId: string) => {
    if (agentId === '') return
    if (reviewLoop === undefined) {
      const other = referenced.find((agent) => agent !== agentId) ?? agentId
      onChange({
        reviewLoop: {
          maker: role === 'maker' ? agentId : other,
          checker: role === 'checker' ? agentId : other,
          maxRounds: 3,
        },
      })
      return
    }
    changeReview({ [role]: agentId })
  }

  const changeStageAgent = (stageId: string, agentId: string) => {
    onChange({
      pipeline: stages.map((stage) =>
        stage.stage === stageId ? { ...stage, agent: agentId } : stage,
      ),
    })
  }

  const addStage = () => {
    const agent = fields.coordinator !== '' ? fields.coordinator : (fields.members[0] ?? '')
    if (agent === '' || stages.length >= TEAM_MAX_PIPELINE_STAGES) return
    onChange({ pipeline: appendStage(stages, agent) })
  }

  return (
    <SettingsGroup
      icon={<Workflow />}
      title={t('editor.pattern.title')}
      description={t('editor.pattern.description')}
    >
      <SegmentedControl
        label={t('editor.pattern.label')}
        value={fields.pattern}
        onChange={(pattern) => onChange({ pattern })}
        options={TEAM_PATTERNS.map((value) => ({ value, label: t(`pattern.${value}`) }))}
      />
      <p className="text-note text-muted">{t(`editor.pattern.hint.${fields.pattern}`)}</p>

      {fields.pattern === 'review-loop' && (
        <div className="flex flex-col gap-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('editor.pattern.maker')}</span>
              <select
                aria-label={t('editor.pattern.maker')}
                className={selectClass}
                value={reviewLoop?.maker ?? ''}
                disabled={referenced.length === 0}
                onChange={(e) => selectReviewAgent('maker', e.target.value)}
              >
                <option value="">{t('editor.pattern.chooseAgent')}</option>
                {reviewLoop !== undefined &&
                  !referenced.includes(reviewLoop.maker) &&
                  reviewLoop.maker !== '' && (
                    <option value={reviewLoop.maker}>{nameOf(reviewLoop.maker)}</option>
                  )}
                {referenced.map((agentId) => (
                  <option key={agentId} value={agentId}>
                    {nameOf(agentId)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-[13px] text-fg2">{t('editor.pattern.checker')}</span>
              <select
                aria-label={t('editor.pattern.checker')}
                className={selectClass}
                value={reviewLoop?.checker ?? ''}
                disabled={referenced.length === 0}
                onChange={(e) => selectReviewAgent('checker', e.target.value)}
              >
                <option value="">{t('editor.pattern.chooseAgent')}</option>
                {reviewLoop !== undefined &&
                  !referenced.includes(reviewLoop.checker) &&
                  reviewLoop.checker !== '' && (
                    <option value={reviewLoop.checker}>{nameOf(reviewLoop.checker)}</option>
                  )}
                {referenced.map((agentId) => (
                  <option key={agentId} value={agentId}>
                    {nameOf(agentId)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label className="block max-w-[220px]">
            <span className="mb-1 block text-[13px] text-fg2">{t('editor.pattern.maxRounds')}</span>
            <input
              type="number"
              min="1"
              max={TEAM_MAX_REVIEW_ROUNDS}
              className={inputClass}
              value={reviewLoop?.maxRounds ?? 3}
              disabled={reviewLoop === undefined}
              onChange={(e) => {
                const value = Math.round(Number(e.target.value))
                if (!Number.isFinite(value)) return
                changeReview({
                  maxRounds: Math.min(TEAM_MAX_REVIEW_ROUNDS, Math.max(1, value)),
                })
              }}
            />
          </label>
          <p className="text-note text-muted">{t('editor.pattern.reviewHint')}</p>
        </div>
      )}

      {fields.pattern === 'pipeline' && (
        <div className="flex flex-col gap-3">
          {stages.length === 0 ? (
            <p className="text-note text-muted">{t('editor.pattern.pipelineEmpty')}</p>
          ) : (
            <ol className="flex flex-col gap-2">
              {stages.map((stage, index) => {
                const dependencies = stage.dependsOn ?? []
                return (
                  <li
                    key={stage.stage}
                    className="flex flex-col gap-2.5 rounded-card bg-paper px-3.5 py-3 shadow-hair2"
                  >
                    <div className="flex items-center gap-2">
                      <span className="tabular text-note text-faint">
                        {t('editor.pattern.stage', { number: index + 1 })}
                      </span>
                      <IconButton
                        label={t('editor.pattern.removeStage', { number: index + 1 })}
                        size="icon-sm"
                        className="ml-auto"
                        onClick={() => onChange({ pipeline: removeStage(stages, stage.stage) })}
                      >
                        <Trash2 />
                      </IconButton>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="block">
                        <span className="mb-1 block text-[13px] text-fg2">
                          {t('editor.pattern.stageAgent')}
                        </span>
                        <select
                          aria-label={t('editor.pattern.stageAgent')}
                          className={selectClass}
                          value={stage.agent}
                          onChange={(e) => changeStageAgent(stage.stage, e.target.value)}
                        >
                          {!referenced.includes(stage.agent) && (
                            <option value={stage.agent}>{nameOf(stage.agent)}</option>
                          )}
                          {referenced.map((agentId) => (
                            <option key={agentId} value={agentId}>
                              {nameOf(agentId)}
                            </option>
                          ))}
                        </select>
                      </label>
                      <div>
                        <span className="mb-1 block text-[13px] text-fg2">
                          {t('editor.pattern.dependsOn')}
                        </span>
                        {stageDependencyOptions(stages, stage.stage).length === 0 ? (
                          <p className="pt-1.5 text-note text-faint">
                            {t('editor.pattern.noDependencies')}
                          </p>
                        ) : (
                          <div className="flex flex-wrap gap-x-3 gap-y-1 pt-1">
                            {stageDependencyOptions(stages, stage.stage).map((option) => {
                              const number =
                                stages.findIndex((candidate) => candidate.stage === option.stage) +
                                1
                              return (
                                <label
                                  key={option.stage}
                                  className="flex items-center gap-1.5 text-ui text-fg2"
                                >
                                  <input
                                    type="checkbox"
                                    checked={dependencies.includes(option.stage)}
                                    onChange={() =>
                                      onChange({
                                        pipeline: setStageDependencies(
                                          stages,
                                          stage.stage,
                                          dependencies.includes(option.stage)
                                            ? dependencies.filter(
                                                (dependency) => dependency !== option.stage,
                                              )
                                            : [...dependencies, option.stage],
                                        ),
                                      })
                                    }
                                  />
                                  {t('editor.pattern.stageDependency', { number })}
                                </label>
                              )
                            })}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>
                )
              })}
            </ol>
          )}
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={stages.length >= TEAM_MAX_PIPELINE_STAGES || referenced.length === 0}
              onClick={addStage}
            >
              <Plus />
              {t('editor.pattern.addStage')}
            </Button>
            {stages.length > 0 && stages.length < referenced.length && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => onChange({ pipeline: seedPipeline(referenced) })}
              >
                {t('editor.pattern.fillStages')}
              </Button>
            )}
          </div>
          <p className="text-note text-muted">{t('editor.pattern.pipelineHint')}</p>
        </div>
      )}

      <IssueList issues={validationIssues('pattern', 'errors')} tone="error" />
      <IssueList issues={validationIssues('pattern', 'warnings')} tone="warn" />
      {validationIssues('pattern', 'warnings').length > 0 && fields.pattern === 'delegate' && (
        <p className="text-note text-muted">{t('editor.pattern.ignoredHint')}</p>
      )}
    </SettingsGroup>
  )
}
