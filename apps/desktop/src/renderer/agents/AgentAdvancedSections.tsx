/** Agent 编辑器的高级配置分区（M11-06 从 AgentSections.tsx 拆出）。 */
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DELEGATION_MAX_CHILDREN_PER_TURN,
  DELEGATION_MAX_DEPTH,
  DELEGATION_MAX_PARALLEL,
  type AgentDraftFields,
  type AgentValidationResult,
  type DelegationPolicy,
} from '@cairn/protocol'
import { inputClass, selectClass } from '../settings/Field.js'
import { useSessionStore } from '../store-context.js'
import { SegmentedControl, Switch } from '../ui/index.js'
import { CATEGORIES, MODES, toggleInList, updateAgentField } from './agent-section-helpers.js'
import { Issues } from './AgentSections.js'
import { agentName, defaultDelegationPolicy, issuesAt } from './model.js'

export function PermissionsSection({
  fields,
  onChange,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
}) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-3">
      {MODES.map((mode) => (
        <label
          key={mode}
          className={`flex cursor-pointer items-start gap-3 rounded-card px-3.5 py-3 shadow-hair2 ${
            fields.permissions === mode ? 'bg-accent-soft' : 'bg-raise'
          }`}
        >
          <input
            type="radio"
            name="agent-permissions"
            className="mt-1"
            checked={fields.permissions === mode}
            onChange={() => onChange(updateAgentField(fields, 'permissions', mode))}
          />
          <span>
            <span className="block text-ui font-medium text-fg">{t(`permissions.${mode}`)}</span>
            <span className="mt-0.5 block text-note text-muted">
              {t(`permissions.${mode}.hint`)}
            </span>
          </span>
        </label>
      ))}
    </section>
  )
}

export function LimitsSection({
  fields,
  onChange,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
}) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-3">
      <p className="text-note text-muted">{t('limits.intro')}</p>
      {(
        [
          ['maxStepsPerTurn', 'limits.steps', 1],
          ['maxTurnDurationMs', 'limits.duration', 60_000],
          ['maxTokensPerTurn', 'limits.tokens', 1],
          ['maxConsecutiveToolErrors', 'limits.toolErrors', 1],
        ] as const
      ).map(([key, label, scale]) => (
        <label key={key} className="block">
          <span className="mb-1 block text-ui text-fg2">{t(label)}</span>
          <input
            type="number"
            min="1"
            className={inputClass}
            value={fields.limits[key] === undefined ? '' : Math.round(fields.limits[key]! / scale)}
            onChange={(e) =>
              onChange(
                updateAgentField(fields, 'limits', {
                  ...fields.limits,
                  [key]: e.target.value === '' ? undefined : Number(e.target.value) * scale,
                }),
              )
            }
          />
        </label>
      ))}
    </section>
  )
}

export function ContextSection({
  fields,
  onChange,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
}) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-center justify-between gap-4">
        <span className="text-ui text-fg2">{t('context.agentsMd')}</span>
        <Switch
          aria-label={t('context.agentsMd')}
          checked={fields.context.includeProjectInstructions}
          onCheckedChange={(on) =>
            onChange(
              updateAgentField(fields, 'context', {
                ...fields.context,
                includeProjectInstructions: on,
              }),
            )
          }
        />
      </div>
      <div>
        <span className="mb-1 block text-ui text-fg2">{t('context.compaction')}</span>
        <SegmentedControl
          label={t('context.compaction')}
          value={fields.context.compaction}
          onChange={(compaction) =>
            onChange(updateAgentField(fields, 'context', { ...fields.context, compaction }))
          }
          options={[
            { value: 'auto', label: t('context.auto') },
            { value: 'off', label: t('context.off') },
          ]}
        />
      </div>
      <label className="block">
        <span className="mb-1 block text-ui text-fg2">{t('context.reserve')}</span>
        <input
          type="number"
          min="1"
          className={inputClass}
          value={fields.context.reserveOutputTokens ?? ''}
          onChange={(e) =>
            onChange(
              updateAgentField(fields, 'context', {
                ...fields.context,
                ...(e.target.value === ''
                  ? { reserveOutputTokens: undefined }
                  : { reserveOutputTokens: Number(e.target.value) }),
              }),
            )
          }
        />
      </label>
    </section>
  )
}

export function MemorySection({ fields }: { readonly fields: AgentDraftFields }) {
  const { t } = useTranslation('agents')
  return (
    <section className="flex flex-col gap-3">
      <p className="text-note leading-relaxed text-muted">{t('memory.description')}</p>
      <dl className="grid grid-cols-[8rem_1fr] gap-x-4 gap-y-2 text-note">
        <dt className="text-muted">{t('memory.scopes')}</dt>
        <dd className="text-fg">
          {fields.memory.scopes.length === 0
            ? t('memory.scopes.none')
            : fields.memory.scopes
                .map((scope) => t(`memory.scope.${scope}`))
                .join(t('memory.scopes.separator'))}
        </dd>
        <dt className="text-muted">{t('memory.write')}</dt>
        <dd className="text-fg">{t(`memory.write.${fields.memory.write}`)}</dd>
      </dl>
    </section>
  )
}

export function CapabilitiesSection({
  fields,
  onChange,
  validation,
}: {
  readonly fields: AgentDraftFields
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
}) {
  const { t } = useTranslation('agents')
  const listSkills = useSessionStore((s) => s.listSkills)
  const listMcpServers = useSessionStore((s) => s.listMcpServers)
  const [skills, setSkills] = useState<readonly { name: string }[]>([])
  const [servers, setServers] = useState<readonly { serverId: string; name: string }[]>([])

  useEffect(() => {
    let cancelled = false
    void listSkills().then((list) => {
      if (!cancelled && list) setSkills(list.map((skill) => ({ name: skill.name })))
    })
    void listMcpServers().then((list) => {
      if (!cancelled && list)
        setServers(list.map((server) => ({ serverId: server.serverId, name: server.name })))
    })
    return () => {
      cancelled = true
    }
  }, [listSkills, listMcpServers])

  const allTools = fields.tools.allow.includes('*')
  const mcpSelectors = fields.tools.allow.filter((item) => item.startsWith('mcp:'))
  const allSkills = fields.skills.allow.includes('*')
  return (
    <section className="flex flex-col gap-6">
      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-ui font-medium text-fg">{t('capabilities.tools')}</span>
          <label className="flex items-center gap-2 text-note text-fg2">
            {t('capabilities.allTools')}
            <Switch
              aria-label={t('capabilities.allTools')}
              checked={allTools}
              onCheckedChange={(on) =>
                onChange(
                  updateAgentField(fields, 'tools', {
                    ...fields.tools,
                    allow: on ? ['*'] : [],
                  }),
                )
              }
            />
          </label>
        </div>
        <div className="grid grid-cols-2 gap-2">
          {CATEGORIES.map((category) => (
            <label
              key={category}
              className="flex items-center gap-2 rounded-item bg-raise px-3 py-2 text-ui text-fg2 shadow-hair2"
            >
              <input
                type="checkbox"
                checked={fields.tools.allow.includes(category)}
                disabled={allTools}
                onChange={() =>
                  onChange(
                    updateAgentField(fields, 'tools', {
                      ...fields.tools,
                      allow: toggleInList(fields.tools.allow, category),
                    }),
                  )
                }
              />
              {t(`capabilities.category.${category}`)}
            </label>
          ))}
        </div>
        <Issues list={issuesAt(validation, 'tools', 'errors')} tone="error" />
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between">
          <span className="text-ui font-medium text-fg">{t('capabilities.skills')}</span>
          <label className="flex items-center gap-2 text-note text-fg2">
            {t('capabilities.allSkills')}
            <Switch
              aria-label={t('capabilities.allSkills')}
              checked={allSkills}
              onCheckedChange={(on) =>
                onChange(
                  updateAgentField(fields, 'skills', {
                    ...fields.skills,
                    allow: on ? ['*'] : [],
                  }),
                )
              }
            />
          </label>
        </div>
        {skills.length === 0 ? (
          <p className="text-note text-muted">{t('capabilities.noSkills')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {skills.map((skill) => (
              <label key={skill.name} className="flex items-center gap-2 text-ui text-fg2">
                <input
                  type="checkbox"
                  checked={allSkills || fields.skills.allow.includes(skill.name)}
                  disabled={allSkills}
                  onChange={() =>
                    onChange(
                      updateAgentField(fields, 'skills', {
                        ...fields.skills,
                        allow: toggleInList(fields.skills.allow, skill.name),
                      }),
                    )
                  }
                />
                <code className="font-mono text-note">{skill.name}</code>
              </label>
            ))}
          </div>
        )}
        <Issues list={issuesAt(validation, 'skills', 'errors')} tone="error" />
      </div>

      <div>
        <span className="mb-2 block text-ui font-medium text-fg">{t('capabilities.mcp')}</span>
        {servers.length === 0 ? (
          <p className="text-note text-muted">{t('capabilities.noMcp')}</p>
        ) : (
          <div className="flex flex-col gap-1.5">
            {servers.map((server) => {
              const selector = `mcp:${server.serverId}`
              return (
                <label key={server.serverId} className="flex items-center gap-2 text-ui text-fg2">
                  <input
                    type="checkbox"
                    checked={mcpSelectors.includes(selector)}
                    onChange={() =>
                      onChange(
                        updateAgentField(fields, 'tools', {
                          ...fields.tools,
                          allow: toggleInList(fields.tools.allow, selector),
                        }),
                      )
                    }
                  />
                  {server.name}
                </label>
              )
            })}
          </div>
        )}
        <p className="mt-1 text-note text-muted">{t('capabilities.mcpHint')}</p>
      </div>
    </section>
  )
}

/** 委派分区（M4-02）：开关、可委派的 Agent、深度 / 并发 / 预算与工作区方式。 */
export function DelegationSection({
  fields,
  currentId,
  onChange,
  validation,
}: {
  readonly fields: AgentDraftFields
  readonly currentId: string | undefined
  readonly onChange: (fields: AgentDraftFields) => void
  readonly validation: AgentValidationResult | undefined
}) {
  const { t, i18n } = useTranslation('agents')
  const agents = useSessionStore((s) => s.agents) ?? []
  const policy = fields.delegation ?? defaultDelegationPolicy()
  const change = (next: Partial<DelegationPolicy>) =>
    onChange(updateAgentField(fields, 'delegation', { ...policy, ...next }))
  const candidates = agents.filter(
    (agent) =>
      agent.agentId !== currentId &&
      !agent.archived &&
      agent.status === 'published' &&
      agent.version > 0,
  )
  const number = (value: string, current: number, min: number, max: number): number => {
    if (value === '') return current
    return Math.min(max, Math.max(min, Math.round(Number(value))))
  }

  return (
    <section className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-4 rounded-card bg-raise px-3.5 py-3 shadow-hair2">
        <span>
          <span className="block text-ui text-fg">{t('delegation.enabled')}</span>
          <span className="mt-0.5 block text-note text-muted">
            {policy.enabled ? t('delegation.enabledHint') : t('delegation.disabledHint')}
          </span>
        </span>
        <Switch
          aria-label={t('delegation.enabled')}
          checked={policy.enabled}
          onCheckedChange={(enabled) => change({ enabled })}
        />
      </div>

      {policy.enabled && (
        <>
          <div>
            <span className="mb-1 block text-ui font-medium text-fg">
              {t('delegation.allowed')}
            </span>
            {candidates.length === 0 ? (
              <p className="text-note text-muted">{t('delegation.noAgents')}</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {candidates.map((agent) => (
                  <label key={agent.agentId} className="flex items-center gap-2 text-ui text-fg2">
                    <input
                      type="checkbox"
                      checked={policy.allowedAgents.includes(agent.agentId)}
                      onChange={() =>
                        change({
                          allowedAgents: toggleInList(policy.allowedAgents, agent.agentId),
                        })
                      }
                    />
                    {agentName(agent, i18n.language)}
                  </label>
                ))}
              </div>
            )}
            <p className="mt-1 text-note text-muted">{t('delegation.allowedHint')}</p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block">
              <span className="mb-1 block text-ui text-fg2">{t('delegation.maxDepth')}</span>
              <input
                type="number"
                min="0"
                max={DELEGATION_MAX_DEPTH}
                className={inputClass}
                value={policy.maxDepth}
                onChange={(e) =>
                  change({
                    maxDepth: number(e.target.value, policy.maxDepth, 0, DELEGATION_MAX_DEPTH),
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-ui text-fg2">{t('delegation.maxChildren')}</span>
              <input
                type="number"
                min="1"
                max={DELEGATION_MAX_CHILDREN_PER_TURN}
                className={inputClass}
                value={policy.maxChildrenPerTurn}
                onChange={(e) =>
                  change({
                    maxChildrenPerTurn: number(
                      e.target.value,
                      policy.maxChildrenPerTurn,
                      1,
                      DELEGATION_MAX_CHILDREN_PER_TURN,
                    ),
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-ui text-fg2">{t('delegation.maxParallel')}</span>
              <input
                type="number"
                min="1"
                max={DELEGATION_MAX_PARALLEL}
                className={inputClass}
                value={policy.maxParallel}
                onChange={(e) =>
                  change({
                    maxParallel: number(
                      e.target.value,
                      policy.maxParallel,
                      1,
                      DELEGATION_MAX_PARALLEL,
                    ),
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-ui text-fg2">{t('delegation.budgetShare')}</span>
              <input
                type="number"
                min="0"
                max="100"
                className={inputClass}
                value={Math.round(policy.childBudgetShare * 100)}
                onChange={(e) =>
                  change({
                    childBudgetShare:
                      number(e.target.value, Math.round(policy.childBudgetShare * 100), 0, 100) /
                      100,
                  })
                }
              />
            </label>
            <label className="block">
              <span className="mb-1 block text-ui text-fg2">{t('delegation.workspace')}</span>
              <select
                aria-label={t('delegation.workspace')}
                className={selectClass}
                value={policy.defaultWorkspace}
                onChange={(e) =>
                  change({
                    defaultWorkspace: e.target.value as DelegationPolicy['defaultWorkspace'],
                  })
                }
              >
                {(['auto', 'shared', 'isolated'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`delegation.workspace.${value}`)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              <span className="mb-1 block text-ui text-fg2">{t('delegation.mergeReview')}</span>
              <select
                aria-label={t('delegation.mergeReview')}
                className={selectClass}
                value={policy.mergeReview}
                onChange={(e) =>
                  change({ mergeReview: e.target.value as DelegationPolicy['mergeReview'] })
                }
              >
                {(['user', 'parent-then-user'] as const).map((value) => (
                  <option key={value} value={value}>
                    {t(`delegation.mergeReview.${value}`)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <Issues list={issuesAt(validation, 'delegation', 'errors')} tone="error" />
        </>
      )}
    </section>
  )
}
