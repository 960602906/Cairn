/**
 * 宿主侧的委派（M4-02、M7-07）：解析目标、构造子运行上下文、登记 delegate / review_loop / pipeline。
 *
 * 从 `host.ts` 拆出，避免单文件过长；共享状态与宿主回调由 `DelegationToolsContext` 注入。
 */
import {
  buildSystemPrompt,
  combinePermissionGates,
  createAgentPathGuard,
  createPermissionEngine,
  createToolPipeline,
  createToolRegistry,
  DEFAULT_PERMISSION_GUARDS,
  DELEGATE_RESULT_INSTRUCTION,
  DelegationSession,
  delegateToolSpec,
  resolveDelegationPolicy,
  resolveDelegationWorkspace,
  reviewLoopToolSpec,
  runDelegation,
  runPipelineToolSpec,
  operatingSystemName,
  toolOutputBudget,
  ToolError,
  ToolErrorCode,
  type AgentRunHandle,
  type DelegationChain,
  type DelegationTarget,
  type JsonSchema,
  type Logger,
  type ModelCallSnapshot,
  type PermissionGate,
  type PermissionGuard,
  type RunContext,
  type RunSupervisor,
  type ToolCheckpoints,
  type ToolRegistry,
} from '@cairn/core'
import {
  type AgentDefinition,
  type DelegateChanges,
  DelegateInput,
  type HostForMain,
  type HostModelConfig,
  type HookConfig,
  type MainForHost,
  type McpToolExposure,
  type McpToolLoadingConfig,
  type ModelRef,
  type PermissionMode,
  type PermissionRule,
  type RpcEndpoint,
  RpcError,
  type RunSnapshotMcpTools,
  type RunSnapshotMemory,
  type RunAgentRef,
  type SkillCatalogEntry,
  type TeamPattern,
  sandboxExecution,
} from '@cairn/protocol'
import { createLoadSkillTool, createPathResolver, createStartCommandTool } from '@cairn/tools'
import { createMcpLazyController } from './host-mcp-lazy.js'
import { registerHostLspTool } from './host-lsp-tools.js'
import { createHostApprovalGate } from './approval-gate.js'
import { createHostChangeRecorder } from './change-recorder.js'
import {
  createHostHookBus,
  createHostToolPipelineHooks,
  createHostTurnHooks,
} from './host-hooks.js'
import { createHostCheckpoints } from './checkpoints.js'
import { registerTeamTools } from './host-team-tools.js'
import type { AgentHostOptions, HostSandboxConfig } from './host.js'

type HostEndpoint = RpcEndpoint<typeof HostForMain, typeof MainForHost>

/** `host.delegate` 解析出的目标（M4-02）；凭据只在宿主内存中使用。 */
export interface DelegatedTarget {
  readonly definition: AgentDefinition
  readonly model: ModelRef
  readonly credential?: { readonly apiKey: string } | undefined
  readonly modelConfig?: HostModelConfig | undefined
  readonly permissionRules: readonly PermissionRule[]
  readonly skills: readonly SkillCatalogEntry[]
  readonly mcpTools: readonly McpToolExposure[]
  readonly workspace: 'shared' | 'isolated'
}

/** 子运行使用的工作区（M4-08）：共享父工作区，或主进程创建的隔离副本。 */
export interface DelegatedWorkspace {
  readonly path: string
  readonly checkpoints: ToolCheckpoints
  /** 嵌套委派的基线影子仓库；省略时主进程按会话解析。 */
  readonly gitDir?: string
}

interface DelegationInit {
  readonly sessionId: string
  readonly runId: string
  readonly agent: RunAgentRef
  readonly mode: 'interactive' | 'unattended'
  readonly artifactsDir?: string | undefined
  readonly secondaryRoots?: readonly string[] | undefined
  readonly shell?: 'auto' | 'cmd' | undefined
  readonly hooks?: readonly HookConfig[] | undefined
  readonly mcpToolLoading?: McpToolLoadingConfig | undefined
  readonly git?:
    | { readonly binary: string; readonly env?: Readonly<Record<string, string>> | undefined }
    | undefined
}

export interface DelegationToolsContext {
  readonly endpoint: HostEndpoint
  readonly options: AgentHostOptions
  readonly init: DelegationInit
  readonly getSupervisor: () => RunSupervisor | undefined
  readonly effectiveSandbox: HostSandboxConfig | undefined
  readonly sandboxFor: (
    config: HostSandboxConfig | undefined,
    definition: AgentDefinition | undefined,
  ) => HostSandboxConfig | undefined
  readonly sandboxUnit: (config: HostSandboxConfig) => {
    readonly guard: PermissionGuard
    readonly config: HostSandboxConfig
  }
  readonly registerMcpToolsInto: (target: ToolRegistry, tools: readonly McpToolExposure[]) => void
  readonly onError: (error: unknown) => void
  readonly now: () => number
  readonly fullAccess: () => boolean
  readonly unlessFullAccessAll: (guards: readonly PermissionGuard[]) => PermissionGuard[]
  readonly delegationApprovalGuard: PermissionGuard
  readonly acquireSharedWrite: () => Promise<() => void>
  readonly delegationTargetModes: Map<string, PermissionMode>
  readonly reportModelCall: (
    call: ModelCallSnapshot,
    skills: readonly { name: string; description: string; pinned: boolean }[],
    memory?: RunSnapshotMemory,
    mcpTools?: RunSnapshotMcpTools,
  ) => void
  readonly pinnedSkillBody: (body: string) => string
  readonly localDate: (ms: number) => string
  readonly logger: Logger
  readonly noCheckpoints: ToolCheckpoints
}

export function createDelegationTools(ctx: DelegationToolsContext) {
  const {
    endpoint,
    options,
    init,
    getSupervisor,
    effectiveSandbox,
    sandboxFor,
    sandboxUnit,
    registerMcpToolsInto,
    onError,
    now,
    fullAccess,
    unlessFullAccessAll,
    delegationApprovalGuard,
    acquireSharedWrite,
    delegationTargetModes,
    reportModelCall,
    pinnedSkillBody,
    localDate,
    logger,
    noCheckpoints,
  } = ctx

  /** 可委派目标的名称与描述（M4-02）；主进程没有这个接口时只列 id。 */
  async function loadDelegateTargets(agentIds: readonly string[]) {
    try {
      const { targets } = await endpoint.request('host.delegate.targets', {
        agents: [...agentIds],
      })
      for (const target of targets) delegationTargetModes.set(target.id, target.permissions)
      return targets
    } catch (error) {
      if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
      return agentIds.map((id) => ({ id, name: id, description: '' }))
    }
  }

  /**
   * 构造委派子运行的工具与上下文（M4-02）：独立的运行时、工具选择、权限规则、Skills 与系统提示词。
   * 子运行可以继续委派时，按同一条链登记 `delegate`。
   */
  async function buildDelegatedContext(
    resolved: DelegatedTarget,
    chain: DelegationChain,
    handleRef: { current?: AgentRunHandle },
    parentGate: PermissionGate,
    parentRunId: string,
    workspace: DelegatedWorkspace,
  ): Promise<RunContext> {
    const definition = resolved.definition
    const childSandbox = sandboxFor(effectiveSandbox, definition)
    /** P2-6：子运行自己的沙箱单元——它的沙箱起不来只降级它自己，不碰根运行的状态。 */
    const childSandboxUnit = childSandbox ? sandboxUnit(childSandbox) : undefined
    const childHookBus = await createHostHookBus({
      sessionId: init.sessionId,
      workspacePath: workspace.path,
      shell: init.shell ?? 'auto',
      hooks: init.hooks,
      ...(childSandbox ? { sandbox: childSandbox } : {}),
    })
    const childSandboxExecution = childSandbox
      ? sandboxExecution(childSandbox.policy, childSandbox.capability)
      : undefined
    const child = await options.createRuntime(
      resolved.model,
      resolved.credential,
      resolved.modelConfig,
    )
    const childRegistry = createToolRegistry()
    const childArtifactsSubdir = () =>
      handleRef.current?.runId ? `runs/${handleRef.current.runId}` : undefined
    const environment =
      (init.artifactsDir !== undefined
        ? await options.registerTools?.(
            childRegistry,
            workspace.path,
            init.shell ?? 'auto',
            childSandbox ? childSandboxUnit?.config : undefined,
            init.artifactsDir,
          )
        : childSandbox
          ? await options.registerTools?.(
              childRegistry,
              workspace.path,
              init.shell ?? 'auto',
              childSandboxUnit?.config,
            )
          : await options.registerTools?.(childRegistry, workspace.path, init.shell ?? 'auto')) ??
      {}
    registerMcpToolsInto(childRegistry, resolved.mcpTools)
    const childMcpLazy = createMcpLazyController({
      registry: childRegistry,
      tools: resolved.mcpTools,
      getAgentDefinition: () => definition,
      config: init.mcpToolLoading,
    })
    if (childRegistry.get('read_file')) registerHostLspTool(childRegistry, endpoint)
    childRegistry.register(
      createStartCommandTool({
        start: (input) => {
          return endpoint.request('host.command.start', {
            ...input,
            runId: handleRef.current?.runId ?? parentRunId,
          })
        },
        ...(childSandbox ? { sandbox: childSandbox.policy } : {}),
        ...(childSandboxExecution ? { execution: childSandboxExecution } : {}),
      }),
    )
    const skills = [...resolved.skills]
    const roots = skills.map((skill) => skill.root)
    if (childRegistry.list().length > 0) {
      childRegistry.register(
        createLoadSkillTool(() =>
          skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            sha256: skill.sha256,
            body: skill.body,
            hasScripts: skill.hasScripts,
            files: skill.files,
            ...(skill.filesTruncated ? { filesTruncated: true as const } : {}),
          })),
        ),
      )
    }
    const policy = resolveDelegationPolicy(definition.delegation)
    let rules: readonly PermissionRule[] = [...resolved.permissionRules]
    const childRules = (): readonly PermissionRule[] =>
      fullAccess() ? rules.filter((rule) => rule.effect !== 'ask') : rules
    const childGuards = unlessFullAccessAll([
      ...DEFAULT_PERMISSION_GUARDS,
      delegationApprovalGuard,
      createAgentPathGuard(definition.pathPolicy, {
        ...(options.caseInsensitive !== undefined
          ? { caseInsensitive: options.caseInsensitive }
          : {}),
      }),
    ])
    const childPermissions = createPermissionEngine({
      rules: childRules,
      guards: childGuards,
      ...(options.caseInsensitive !== undefined
        ? { caseInsensitive: options.caseInsensitive }
        : {}),
    })
    /**
     * P2-6：子沙箱单元只并进自己流水线的权限门。`effectiveGate` 传给孙运行时不带沙箱状态，
     * 孙运行有自己的单元。
     */
    const childGate = childSandboxUnit
      ? createPermissionEngine({
          rules: childRules,
          guards: [...childGuards, childSandboxUnit.guard],
          ...(options.caseInsensitive !== undefined
            ? { caseInsensitive: options.caseInsensitive }
            : {}),
        })
      : childPermissions
    // 嵌套委派继承整条祖先链：下一层以“父运行限制 ∩ 当前子 Agent 权限”为上限。
    const effectiveGate = combinePermissionGates(parentGate, childPermissions)
    await registerDelegateTool(
      childRegistry,
      policy,
      chain,
      handleRef,
      effectiveGate,
      parentRunId,
      workspace.checkpoints,
      workspace.path,
      workspace.gitDir,
    )
    const specs = childMcpLazy.visibleSpecs('normal', false)
    const hasTools = specs.length > 0
    const childPipeline = hasTools
      ? createToolPipeline({
          registry: childRegistry,
          permissions: childGate,
          restriction: parentGate,
          approvals: createHostApprovalGate({
            endpoint,
            // 无人值守运行没有用户可回答（ADR-0018）：子运行的审批门继承父运行的模式，
            // 遇到 `ask` 立即按 deny 返回，而不是永久等待（P0-4）。
            unattended: init.mode !== 'interactive',
            onRule: (rule) => (rules = [...rules, rule]),
            attribution: () => ({
              runId: handleRef.current?.runId ?? '',
              parentRunId,
              agent: { id: definition.id, version: definition.version },
            }),
          }),
          checkpoints: workspace.checkpoints,
          ...(childHookBus
            ? {
                hooks: createHostToolPipelineHooks(childHookBus, {
                  sessionId: init.sessionId,
                  workspacePath: workspace.path,
                  unattended: init.mode !== 'interactive',
                }),
              }
            : {}),
          changes: createHostChangeRecorder(endpoint),
          workspaceRoot: workspace.path,
          resolvePath: createPathResolver(workspace.path, {
            readOnlyRoots: () => roots,
            extraRoots: () => options.getSecondaryRoots?.() ?? init.secondaryRoots ?? [],
            ...(init.artifactsDir
              ? {
                  artifactsDir: init.artifactsDir,
                  artifactWriteSubdir: childArtifactsSubdir,
                }
              : {}),
          }),
          log: logger,
          maxOutputTokens: toolOutputBudget(child.model.profile),
          createId: options.createId,
        })
      : undefined
    // 子 Agent 按自己的定义读记忆（M7-02）：只读子 Agent 默认只有会话范围。
    const loadChildMemory = async (): Promise<string | undefined> => {
      try {
        const loaded = await endpoint.request('host.memory', {
          agent: { id: definition.id, version: definition.version },
        })
        return loaded.text
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        return undefined
      }
    }
    const loadChildProjectInstructions = async (): Promise<string | undefined> => {
      if (definition.context.includeProjectInstructions === false) return undefined
      try {
        const loaded = await endpoint.request('host.agentsMd', {})
        return loaded.text
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
        return undefined
      }
    }
    /** 每轮用子运行自己的工作区路径重装提示词，避免继承父运行的 prepareTurn（主工作区路径 + 编排工具）。 */
    const buildChildSystemPrompt = (input: {
      readonly memory?: string | undefined
      readonly projectInstructions?: string | undefined
      readonly skillList?: readonly {
        readonly name: string
        readonly description: string
        readonly body?: string
      }[]
    }): string => {
      const skillList = input.skillList ?? []
      const prompt = buildSystemPrompt({
        tools: hasTools,
        artifacts: init.artifactsDir !== undefined,
        environment: {
          os: operatingSystemName(options.platform ?? process.platform),
          ...(hasTools && environment.shell ? { shell: environment.shell } : {}),
          workspacePath: workspace.path,
          date: localDate(now()),
        },
        ...(definition.instructions.trim() ? { agentInstructions: definition.instructions } : {}),
        ...(input.projectInstructions ? { projectInstructions: input.projectInstructions } : {}),
        ...(input.memory ? { memory: input.memory } : {}),
        ...(skillList.length > 0 ? { skills: skillList } : {}),
        ...(childMcpLazy.deferredCatalog
          ? { deferredMcpCatalog: childMcpLazy.deferredCatalog }
          : {}),
      })
      return `${prompt}\n\n${DELEGATE_RESULT_INSTRUCTION}`
    }
    const pinnedSkills = skills.some((skill) => skill.pinned)
      ? skills.map((skill) => ({
          name: skill.name,
          description: skill.description,
          ...(skill.pinned ? { body: pinnedSkillBody(skill.body) } : {}),
        }))
      : []
    const childMemory = await loadChildMemory()
    const projectInstructions = await loadChildProjectInstructions()
    const systemPrompt = buildChildSystemPrompt({
      ...(childMemory === undefined ? {} : { memory: childMemory }),
      ...(projectInstructions === undefined ? {} : { projectInstructions }),
      ...(pinnedSkills.length > 0 ? { skillList: pinnedSkills } : {}),
    })
    return {
      runtime: child.runtime,
      model: child.model,
      // 委派不设运行限额：子运行沿用任务本身，不再继承自身 Agent 的步数 / token / 时长 / 成本上限。
      limits: {},
      systemPrompt,
      prepareTurn: async () => {
        const [memory, agentsMd] = await Promise.all([
          loadChildMemory(),
          loadChildProjectInstructions(),
        ])
        return {
          systemPrompt: buildChildSystemPrompt({
            ...(memory === undefined ? {} : { memory }),
            ...(agentsMd === undefined ? {} : { projectInstructions: agentsMd }),
            ...(pinnedSkills.length > 0 ? { skillList: pinnedSkills } : {}),
          }),
          // 显式回填子运行工具，防止任何回退路径把父运行的编排工具塞进来。
          tools: childMcpLazy.visibleSpecs('normal', false),
        }
      },
      onModelCall: (call) =>
        reportModelCall(call, resolved.skills, undefined, childMcpLazy.snapshotStats()),
      tools: specs,
      refreshTools: childMcpLazy.refreshTools,
      checkpoints: workspace.checkpoints,
      ...(childHookBus
        ? {
            ...createHostTurnHooks(
              childHookBus,
              {
                sessionId: init.sessionId,
                workspacePath: workspace.path,
                unattended: init.mode !== 'interactive',
              },
              { aborted: false, addEventListener: () => {}, removeEventListener: () => {} },
            ),
            onHookError: onError,
          }
        : {}),
      onCheckpointError: onError,
      ...(childPipeline ? { toolPipeline: childPipeline } : {}),
    }
  }

  /**
   * 登记 `delegate` 与 `review_loop` 工具（M4-02、M7-07）：权限 → 校验 → 解析目标 → 创建子运行
   * → 等待 → 结构化结果。未启用委派、没有可委派目标或深度已到上限时不登记，模型看不到它们。
   */
  async function registerDelegateTool(
    target: ToolRegistry,
    policy: ReturnType<typeof resolveDelegationPolicy>,
    chain: DelegationChain,
    handleRef: { current?: AgentRunHandle },
    parentGate: PermissionGate,
    parentRunId: string,
    parentCheckpoints: ToolCheckpoints,
    parentWorkspacePath: string,
    parentGitDir?: string,
    teamPattern?: TeamPattern,
  ): Promise<void> {
    const maxDepth = Math.min(chain.maxDepth ?? policy.maxDepth, policy.maxDepth)
    if (!policy.enabled || policy.allowedAgents.length === 0 || chain.depth + 1 > maxDepth) {
      return
    }
    const targets = await loadDelegateTargets(policy.allowedAgents)
    const spec = delegateToolSpec(targets)
    if (!spec) return
    const readOnlyTargets = targets.filter(
      (item) => !('permissions' in item) || item.permissions === 'read-only',
    )
    // 审查循环与流水线只在对应团队模板里暴露（M11-07）；普通会话只有 delegate。
    const loopSpec = teamPattern === 'review-loop' ? reviewLoopToolSpec(readOnlyTargets) : undefined
    const pipelineSpec =
      teamPattern === 'pipeline' ? runPipelineToolSpec(readOnlyTargets) : undefined
    let session: DelegationSession | undefined
    const delegationSession = (parent: AgentRunHandle): DelegationSession =>
      (session ??= new DelegationSession({ policy, parent, chain }))

    /** 解析委派目标；主进程的错误映射成工具错误。 */
    async function resolveDelegationTarget(agentId: string): Promise<DelegatedTarget> {
      try {
        return await endpoint.request('host.delegate', { agent: agentId })
      } catch (error) {
        if (error instanceof RpcError) {
          throw new ToolError(
            error.code,
            `Cannot delegate to ${agentId}: ${error.code}`,
            error.params ?? {},
          )
        }
        throw error
      }
    }

    /**
     * 创建并执行一次子运行：工作区、上下文、限额、改动集与清理都在这里。
     * `delegate` 与 `review_loop` 共用同一条边界；已解析的目标可以传入，避免重复请求主进程。
     */
    async function runDelegatedChild(
      parent: AgentRunHandle,
      owner: DelegationSession,
      input: DelegateInput,
      resolvedTarget?: DelegatedTarget,
    ) {
      // P1-8：在第一次 await 之前同步占位——名额的检查与占用一步完成，同一模型步里并行执行的
      // 多个委派（delegate 并行调用、流水线的并发波）不再都以「计数为 0」通过校验。
      try {
        const { policy: freshPolicy } = await endpoint.request('host.delegation.policy', {})
        owner.updatePolicy(freshPolicy)
      } catch (error) {
        if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') onError(error)
      }
      const validation = owner.reserve(input)
      if (!validation.ok) {
        const problem = validation.issues.find((entry) => entry.severity === 'error')
        if (problem) {
          throw new ToolError(problem.code, problem.code, problem.params ?? {})
        }
      }
      const resolved = resolvedTarget ?? (await resolveDelegationTarget(input.agent))
      const childPolicy = resolveDelegationPolicy(resolved.definition.delegation)
      const childChain: DelegationChain = {
        agentIds: [...chain.agentIds, resolved.definition.id],
        depth: chain.depth + 1,
        maxDepth: Math.min(maxDepth, childPolicy.maxDepth),
      }
      const childHandleRef: { current?: AgentRunHandle } = {}
      const childRunId = options.createId()
      const readOnly = resolved.definition.permissions === 'read-only'
      // P1-9：模型显式 `shared` 不能弱化策略解析出的隔离（写入类 Agent 绕过隔离的洞），
      // 统一走 resolveDelegationWorkspace 的钳制逻辑。
      let workspaceMode: 'shared' | 'isolated' = resolveDelegationWorkspace(
        policy,
        input,
        resolved.definition.permissions,
      )
      let workspacePath = parentWorkspacePath
      let childCheckpoints = parentCheckpoints
      let childGitDir = parentGitDir
      let isolatedRunId: string | undefined
      let releaseShared: (() => void) | undefined
      // 占位交到 runDelegation 之后（它自己负责子运行创建失败的回滚），这里不再撤销。
      let handedOff = false
      try {
        if (workspaceMode === 'isolated') {
          let baseCommit: string | undefined
          try {
            const base = await parentCheckpoints.create('delegation')
            baseCommit = base?.id
          } catch (error) {
            onError(error)
          }
          if (baseCommit === undefined) {
            // 没有可用的检查点（未安装 Git 等）：退化为共享写入，由会话级锁串行。
            workspaceMode = 'shared'
          } else {
            try {
              const created = await endpoint.request('host.workspace.create', {
                projectPath: parentWorkspacePath,
                baseCommit,
                sessionId: init.sessionId,
                runId: childRunId,
                ...(parentGitDir !== undefined ? { gitDir: parentGitDir } : {}),
              })
              workspacePath = created.path
              isolatedRunId = childRunId
              childGitDir = created.checkpoint.gitDir
              childCheckpoints = options.openCheckpoints
                ? createHostCheckpoints({
                    gitDir: created.checkpoint.gitDir,
                    ref: created.checkpoint.ref,
                    workTree: created.path,
                    open: options.openCheckpoints,
                    ...(init.git
                      ? {
                          gitBinary: init.git.binary,
                          ...(init.git.env ? { gitEnv: init.git.env } : {}),
                        }
                      : {}),
                    // 追加项与默认排除（node_modules/ 等）合并，不覆盖。
                    extraExcludes: ['.git'],
                    onError,
                  })
                : noCheckpoints
            } catch (error) {
              // 主进程没有隔离工作区服务、磁盘配额或创建失败：回退到共享写入。
              onError(error)
              workspaceMode = 'shared'
            }
          }
        }
        if (workspaceMode === 'shared' && !readOnly) {
          releaseShared = await acquireSharedWrite()
        }
        const context = await buildDelegatedContext(
          resolved,
          childChain,
          childHandleRef,
          parentGate,
          handleRef.current?.runId ?? parentRunId,
          {
            path: workspacePath,
            checkpoints: childCheckpoints,
            ...(childGitDir !== undefined ? { gitDir: childGitDir } : {}),
          },
        )
        if (!getSupervisor()) {
          throw new ToolError(ToolErrorCode.ExecutionFailed, 'The host is not ready.')
        }
        handedOff = true
        return await runDelegation({
          sessionId: init.sessionId,
          supervisor: getSupervisor()!,
          parent,
          session: owner,
          target: {
            definition: resolved.definition,
            context,
            workspace: { path: workspacePath },
          } satisfies DelegationTarget,
          input,
          childRunId,
          workspace: workspaceMode,
          systemPrompt: context.systemPrompt ?? '',
          onChildCreated: (created) => (childHandleRef.current = created),
          ...(isolatedRunId !== undefined
            ? {
                // 隔离工作区里的改动先算成改动集（`changeset.created` 早于 `run.child.completed`），
                // 再由下面的 finally 清理工作区。
                collectChanges: async (childId: string): Promise<DelegateChanges | undefined> => {
                  try {
                    const created = await endpoint.request('host.changeset.create', {
                      runId: childId,
                      parentRunId: parent.runId,
                    })
                    return {
                      changeSetId: created.changeSetId,
                      files: created.files,
                      merge: 'pending_review',
                    }
                  } catch (error) {
                    // 旧主进程没有这个接口，或改动集生成失败：委派结果照常返回。
                    if (!(error instanceof RpcError) || error.code !== 'rpc.method_not_found') {
                      onError(error)
                    }
                    return undefined
                  }
                },
              }
            : {}),
        })
      } catch (error) {
        // P1-8：还没交到 runDelegation 就失败（目标解析、工作区创建、上下文构建等）：
        // 撤销占位，失败的尝试不消耗本轮名额。runDelegation 内部负责创建失败时的回滚。
        if (!handedOff) owner.cancelReservation(input)
        throw error
      } finally {
        releaseShared?.()
        if (isolatedRunId !== undefined) {
          try {
            await endpoint.request('host.workspace.cleanup', { runId: isolatedRunId })
          } catch (error) {
            onError(error)
          }
        }
      }
    }

    const invalidInput = (
      label: string,
      error: { issues: { path: PropertyKey[]; message: string }[] },
    ) =>
      new ToolError(
        ToolErrorCode.InvalidInput,
        `Invalid ${label} input: ${error.issues
          .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
          .join('; ')}`,
      )

    target.register({
      name: spec.name,
      description: spec.description,
      inputSchema: spec.inputSchema as JsonSchema,
      category: 'delegate',
      source: { kind: 'builtin' },
      trust: 'builtin',
      parallel: true,
      async execute(raw) {
        const parsed = DelegateInput.safeParse(raw)
        if (!parsed.success) throw invalidInput('delegate', parsed.error)
        const parent = handleRef.current
        if (!parent) {
          throw new ToolError(ToolErrorCode.ExecutionFailed, 'Delegation is not ready yet.')
        }
        const result = await runDelegatedChild(parent, delegationSession(parent), parsed.data)
        const content: { type: 'text'; text: string }[] = [
          { type: 'text', text: JSON.stringify(result) },
        ]
        if (
          policy.mergeReview === 'parent-then-user' &&
          result.changes !== undefined &&
          result.changes.files.length > 0
        ) {
          content.push({
            type: 'text',
            text:
              'Merge review policy is parent-then-user: inspect the changed files and ' +
              'summarize your review for the user before they apply or reject the change set.',
          })
        }
        return { content }
      },
    })

    registerTeamTools({
      target,
      loopSpec,
      pipelineSpec,
      policy,
      handleRef,
      delegationSession,
      resolveDelegationTarget,
      runDelegatedChild,
      createId: options.createId,
    })
  }

  return { loadDelegateTargets, registerDelegateTool }
}
