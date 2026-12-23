/**
 * 宿主进程生命周期（M0-13c，ADR-0003，架构 §4、§21）。
 *
 * `startHost(init)`：启动宿主进程 → 协议握手 → `host.init`。成功后：
 * - 宿主发出的 `host.event` 交给存储服务分配 seq、落库、转发；其他会话的事件丢弃；
 * - 定期请求 `host.heartbeat`，超时视为卡死；
 * - 宿主意外退出或卡死时结束进程，写入 `session.crashed`（错误码 `host.exited` / `host.unresponsive`）。
 *
 * `host.init` 前按模型解析凭据（M1-03b，ADR-0010）与模型配置（M1-04b），只经 `host.init` 传给宿主；
 * 无法解析（系统加密不可用、无法解密、模型已从配置中删除）按启动失败处理，原因的错误码记入 `cause`。
 * 适用于会话的权限规则（M1-10c）同样在 `host.init` 前汇总并下发；检查点位置（M1-12b）与用户的自定义说明
 * （M1-13b）也是。
 *
 * 宿主的 `host.approval.request` 与 `host.approval.cancelled`（M1-11a）交给审批服务（M1-11b），会话与运行
 * 同样按这个宿主填入。宿主退出或崩溃时仍未决的审批一并取消；崩溃时补写 `approval.resolved`
 * （`cancelled`，由系统决定），之后再写 `session.crashed`。
 *
 * 宿主的 `changes.record`（M1-08b）交给改动服务，会话与运行按这个宿主填入，宿主不能写入其他会话的记录。
 *
 * 启动失败（进程无法创建、握手或初始化超时、协议不兼容）同样写入 `session.crashed`
 * （`host.start_failed`），并以 `RpcError` 拒绝。`stop()` 请求宿主正常退出，超时后强制结束，
 * 不写崩溃事件。
 *
 * 并发上限、空闲回收与退出清理由会话管理器（M0-13d）负责。
 */
import {
  createEndpoint,
  HostForMain,
  MainForHost,
  RpcError,
  type ErrorInfo,
  type RequestOptions,
  type RpcEndpoint,
  type UnsequencedEvent,
  type ScheduledTaskCreate,
  type ScheduledTaskUpdate,
  EventTypes,
} from '@cairn/protocol'
import { coveredSeqRange, RunSupervisorErrorCode } from '@cairn/core'
import type { HostProcess } from './host-process.js'

export type {
  HostCheckpointLocation,
  HostDelegateTargetInfo,
  HostDelegationTarget,
  HostExit,
  HostGit,
  HostHandle,
  HostInit,
  HostSandboxInit,
  HostState,
  HostSupervisor,
  HostSupervisorOptions,
} from './host-supervisor-types.js'
import type {
  HostExit,
  HostState,
  HostSupervisor,
  HostSupervisorOptions,
} from './host-supervisor-types.js'

type Timer = ReturnType<typeof setTimeout>

export const HostErrorCode = {
  /** 宿主无法启动：进程创建失败、握手或初始化失败。 */
  StartFailed: 'host.start_failed',
  /** 宿主进程意外退出。 */
  Exited: 'host.exited',
  /** 心跳超时，宿主视为卡死并被结束。 */
  Unresponsive: 'host.unresponsive',
} as const

function compactionWithRange(
  events: HostSupervisorOptions['events'],
  sessionId: string,
  event: UnsequencedEvent,
): UnsequencedEvent {
  if (event.type !== EventTypes.CONTEXT_COMPACTED || event.payload.replacedSeq !== undefined)
    return event
  const readAfter = events.readAfter
  if (!readAfter) return event
  const range = coveredSeqRange(readAfter(sessionId, 0), event.payload.coversTurns)
  if (!range) return event
  return { ...event, payload: { ...event.payload, replacedSeq: [range[0], range[1]] } }
}

export function createHostSupervisor(options: HostSupervisorOptions): HostSupervisor {
  const startTimeoutMs = options.startTimeoutMs ?? 20_000
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5_000
  const heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000
  const shutdownTimeoutMs = options.shutdownTimeoutMs ?? 3_000
  const now = options.now ?? Date.now

  return {
    async startHost(init) {
      const { sessionId, runId } = init

      const recordCrash = (error: ErrorInfo) => {
        try {
          options.events.publish([
            {
              v: 1,
              sessionId,
              runId,
              ts: now(),
              type: EventTypes.SESSION_CRASHED,
              payload: { error },
            },
          ])
        } catch (e) {
          options.onError?.(e)
        }
      }

      if (options.ensureWorkspace) {
        try {
          await options.ensureWorkspace(sessionId)
        } catch (cause) {
          const info =
            cause instanceof RpcError ? cause.toInfo() : { code: 'workspace.restore_failed' }
          options.onError?.(cause)
          recordCrash(info)
          throw cause instanceof RpcError ? cause : new RpcError(info.code, info.params)
        }
      }

      let proc: HostProcess
      try {
        proc = options.spawn(sessionId)
      } catch (cause) {
        options.onError?.(cause)
        const error = { code: HostErrorCode.StartFailed }
        recordCrash(error)
        throw new RpcError(error.code)
      }

      let state: HostState = 'starting'
      let heartbeat: Timer | undefined
      let stopping: Promise<HostExit> | undefined
      let resolveExited!: (exit: HostExit) => void
      const exited = new Promise<HostExit>((resolve) => (resolveExited = resolve))

      const endpoint: RpcEndpoint<typeof MainForHost, typeof HostForMain> = createEndpoint(
        proc.channel,
        { local: MainForHost, remote: HostForMain },
      )

      /** 宿主请求、尚未结束的审批。 */
      const approvals = new Set<string>()
      /**
       * 先于请求到达的取消：宿主的事件立即发出，请求要等握手完成后才发出，请求刚发出就取消时
       * 取消可能先到。
       */
      const cancelledEarly = new Set<string>()
      /** 宿主请求、尚未回答的用户提问。 */
      const questions = new Set<string>()
      const cancelledQuestionsEarly = new Set<string>()

      const finish = (exit: HostExit) => {
        if (state === 'stopped' || state === 'crashed') return
        state = exit.reason
        if (heartbeat !== undefined) clearTimeout(heartbeat)
        endpoint.close()
        proc.kill()
        for (const approvalId of approvals) {
          options.cancelApproval?.(sessionId, approvalId)
          if (exit.error) {
            try {
              options.events.publish([
                {
                  v: 1,
                  sessionId,
                  runId,
                  ts: now(),
                  type: EventTypes.APPROVAL_RESOLVED,
                  payload: { approvalId, decision: 'cancelled', decidedBy: 'system' },
                },
              ])
            } catch (e) {
              options.onError?.(e)
            }
          }
        }
        approvals.clear()
        cancelledEarly.clear()
        for (const questionId of questions) options.cancelQuestion?.(sessionId, questionId)
        questions.clear()
        cancelledQuestionsEarly.clear()
        if (exit.error) recordCrash(exit.error)
        resolveExited(exit)
      }
      const crash = (code: string, params?: ErrorInfo['params']) =>
        finish({ reason: 'crashed', error: params ? { code, params } : { code } })

      proc.onExit((exitCode) => {
        if (state === 'stopping') finish({ reason: 'stopped' })
        else
          crash(state === 'starting' ? HostErrorCode.StartFailed : HostErrorCode.Exited, {
            exitCode,
          })
      })

      endpoint.handle('host.summarize', async ({ transcript }) => {
        const text = await options.summarize?.(sessionId, transcript)
        return text ? { text } : {}
      })

      endpoint.handle('host.sessionBrief', () => {
        const text = options.sessionBrief?.(sessionId)?.trim()
        return text ? { text } : {}
      })

      endpoint.handle('host.agentsMd', () => {
        const loaded = options.loadAgentsMd?.(sessionId)
        if (!loaded) return {}
        const { text, sha256, bytes, truncated, lines } = loaded
        return { text, context: { agentsMd: { sha256, bytes, truncated, lines } } }
      })

      endpoint.handle('host.memory', ({ agent, query }) => {
        try {
          const loaded = options.loadMemory?.(sessionId, agent, query)
          if (!loaded) return {}
          const { text, entries, dropped, truncated, memoryIds, memoryItems } = loaded
          return {
            text,
            entries,
            dropped,
            truncated,
            ...(memoryIds === undefined ? {} : { memoryIds: [...memoryIds] }),
            ...(memoryItems === undefined ? {} : { memoryItems: [...memoryItems] }),
          }
        } catch (error) {
          // 读记忆失败不该让这一轮失败：宿主按没有记忆继续。
          options.onError?.(error)
          return {}
        }
      })

      endpoint.handle('host.memory.remember', ({ runId: sourceRunId, agent, scope, content }) => {
        if (!options.rememberMemory) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.rememberMemory(sessionId, {
          runId: sourceRunId,
          agent,
          scope,
          content,
        })
      })

      endpoint.handle('host.memory.forget', ({ runId: sourceRunId, agent, memoryId }) => {
        if (!options.forgetMemory) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.forgetMemory(sessionId, {
          runId: sourceRunId,
          agent,
          memoryId,
        })
      })

      endpoint.handle('host.memory.update', ({ runId: sourceRunId, agent, memoryId, content }) => {
        if (!options.correctMemory) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.correctMemory(sessionId, {
          runId: sourceRunId,
          agent,
          memoryId,
          content,
        })
      })

      endpoint.handle('host.memory.recall', async ({ agent, query, limit }) => {
        if (!options.recallMemory) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        const result = await options.recallMemory(sessionId, {
          agent,
          query,
          ...(limit === undefined ? {} : { limit }),
        })
        return { entries: [...result.entries] }
      })

      endpoint.handle('host.messages.targets', () => ({
        targets: [...(options.listMessageTargets?.(sessionId) ?? [])],
      }))

      endpoint.handle('host.messages.send', (params) => {
        if (!options.sendSessionMessage) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.sendSessionMessage(sessionId, params)
      })

      endpoint.handle('host.messages.inbox', () => {
        try {
          const loaded = options.loadUnreadMessages?.(sessionId)
          if (!loaded) return { messages: [], hasMore: false }
          return { messages: [...loaded.messages], hasMore: loaded.hasMore }
        } catch (error) {
          // 读收件箱失败不该让这一轮失败：宿主按没有跨会话消息继续。
          options.onError?.(error)
          return { messages: [], hasMore: false }
        }
      })

      endpoint.handle('host.messages.get', ({ messageId }) => {
        if (!options.loadMessage) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.loadMessage(sessionId, messageId)
      })

      endpoint.handle('host.messages.read', ({ messageIds }) => {
        options.markMessagesRead?.(sessionId, messageIds)
        return {}
      })

      endpoint.handle('host.mainFile.read', async ({ path: filePath }) => {
        if (!options.readMainFile) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.readMainFile(sessionId, filePath)
      })

      endpoint.handle('host.web.fetch', async ({ url, maxOutputTokens }) => {
        if (!options.webFetch) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.webFetch(url, maxOutputTokens)
      })

      endpoint.handle('host.web.search', async ({ query, maxResults }) => {
        if (!options.webSearch) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.webSearch(query, maxResults)
      })

      endpoint.handle('host.skills', () => {
        try {
          return { skills: [...(options.loadSkills?.(sessionId, init.agent) ?? [])] }
        } catch (error) {
          options.onError?.(error)
          return { skills: [] }
        }
      })

      endpoint.handle('host.scopedRules', () => {
        try {
          const text = options.loadScopedRules?.(sessionId)
          return text ? { text } : {}
        } catch (error) {
          options.onError?.(error)
          return {}
        }
      })

      endpoint.handle('host.mcp.call', async ({ serverId, toolName, input, maxOutputTokens }) => {
        if (!options.callMcpTool) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.callMcpTool(sessionId, serverId, toolName, input, maxOutputTokens)
      })

      endpoint.handle('host.lsp.query', async (params) => {
        if (!options.lspQuery) {
          return { available: false, text: 'LSP is not available in this host.' }
        }
        return options.lspQuery(params)
      })

      endpoint.handle('host.lsp.notifyFileChanged', async (params) => {
        if (!options.lspNotifyFileChanged) return {}
        return options.lspNotifyFileChanged(params)
      })

      endpoint.handle('host.browser.preview', async (params) => {
        if (!options.browserPreview) {
          throw new RpcError('browser_preview.unavailable', {
            detail: 'Browser preview is unavailable.',
          })
        }
        return options.browserPreview(params)
      })

      endpoint.handle('changes.record', (input) => {
        if (!options.recordChange) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.recordChange(sessionId, runId, input)
      })

      endpoint.handle('host.delegate', async ({ agent }) => {
        if (!options.resolveDelegation) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        const target = await options.resolveDelegation(sessionId, agent)
        if (!target) throw new RpcError('delegation.agent_not_published', { agent })
        return target
      })

      endpoint.handle('host.delegate.targets', ({ agents }) => ({
        targets: [...(options.resolveDelegateTargets?.(sessionId, agents) ?? [])],
      }))

      endpoint.handle('host.delegation.policy', () => {
        if (!options.resolveDelegationPolicy) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return { policy: options.resolveDelegationPolicy(sessionId, init.agent) }
      })

      endpoint.handle('host.workspace.create', async (input) => {
        if (!options.createIsolatedWorkspace) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.createIsolatedWorkspace(input)
      })

      endpoint.handle('host.workspace.cleanup', async ({ runId: childRunId }) => ({
        cleaned: (await options.cleanupWorkspace?.(childRunId)) ?? false,
      }))

      endpoint.handle('host.changeset.create', async (input) => {
        if (!options.createChangeSet) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.createChangeSet(sessionId, input)
      })

      const agentAdmin = () => {
        if (!options.agentAdmin) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.agentAdmin
      }
      endpoint.handle('host.agent.list', (input) => agentAdmin().list({ ...input, sessionId }))
      endpoint.handle('host.agent.get', (input) => agentAdmin().get(input))
      endpoint.handle('host.agent.create', (input) => agentAdmin().create(input))
      endpoint.handle('host.agent.update', (input) => agentAdmin().update(input))
      endpoint.handle('host.agent.delete', (input) => agentAdmin().delete(input))

      const mcpAdmin = () => {
        if (!options.mcpAdmin) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.mcpAdmin
      }
      endpoint.handle('host.mcp.list', () => {
        const { servers } = mcpAdmin().list()
        return { servers: [...servers] }
      })
      endpoint.handle('host.mcp.get', (input) => mcpAdmin().get(input))
      endpoint.handle('host.mcp.create', (input) => mcpAdmin().create(input))
      endpoint.handle('host.mcp.update', (input) => mcpAdmin().update(input))
      endpoint.handle('host.mcp.delete', (input) => mcpAdmin().delete(input))

      const hookAdmin = () => {
        if (!options.hookAdmin) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.hookAdmin
      }
      endpoint.handle('host.hooks.list', () => hookAdmin().list(sessionId))
      endpoint.handle('host.hooks.create', (input) => hookAdmin().create(sessionId, input))
      endpoint.handle('host.hooks.update', (input) => hookAdmin().update(sessionId, input))
      endpoint.handle('host.hooks.delete', (input) => hookAdmin().delete(sessionId, input))

      endpoint.handle('host.command.start', async (input) => {
        if (!options.startCommand) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        return options.startCommand(sessionId, {
          runId: input.runId,
          command: input.command,
          cwd: input.cwd,
          ...(input.timeoutSeconds === undefined ? {} : { timeoutSeconds: input.timeoutSeconds }),
        })
      })

      const scheduleChat = options.scheduleChat
      endpoint.handle('host.schedule.list', () => {
        if (!scheduleChat) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        scheduleChat.assertAllowed(sessionId)
        return { tasks: [...scheduleChat.list()] }
      })
      endpoint.handle('host.schedule.preview', ({ spec }) => {
        if (!scheduleChat) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.preview(spec)
      })
      endpoint.handle('host.schedule.create', (input) => {
        if (!scheduleChat) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.create(input as ScheduledTaskCreate & { confirmFullAccess?: true })
      })
      endpoint.handle('host.schedule.update', (input) => {
        if (!scheduleChat) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.update(input as ScheduledTaskUpdate & { confirmFullAccess?: true })
      })
      endpoint.handle('host.schedule.remove', ({ taskId }) => {
        if (!scheduleChat) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        scheduleChat.assertAllowed(sessionId)
        scheduleChat.remove(taskId)
        return {}
      })
      endpoint.handle('host.schedule.setEnabled', ({ taskId, enabled }) => {
        if (!scheduleChat) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        scheduleChat.assertAllowed(sessionId)
        return scheduleChat.setEnabled(taskId, enabled)
      })

      endpoint.handle('host.snapshot', (snapshot) => {
        if (!options.recordSnapshot) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        options.recordSnapshot(sessionId, snapshot)
        return {}
      })

      endpoint.handle('host.approval.request', async (request) => {
        if (!options.requestApproval) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        if (cancelledEarly.delete(request.approvalId)) {
          throw new RpcError('approval.cancelled', { approvalId: request.approvalId })
        }
        approvals.add(request.approvalId)
        try {
          return await options.requestApproval(sessionId, runId, request)
        } finally {
          approvals.delete(request.approvalId)
        }
      })
      endpoint.on('host.approval.cancelled', ({ approvalId }) => {
        if (!approvals.delete(approvalId)) {
          cancelledEarly.add(approvalId)
          return
        }
        options.cancelApproval?.(sessionId, approvalId)
      })

      endpoint.handle('host.question.request', async (request) => {
        if (!options.requestQuestion) throw new RpcError(RunSupervisorErrorCode.Unsupported)
        if (cancelledQuestionsEarly.delete(request.questionId)) {
          throw new RpcError('question.cancelled', { questionId: request.questionId })
        }
        questions.add(request.questionId)
        try {
          return await options.requestQuestion(sessionId, request)
        } finally {
          questions.delete(request.questionId)
        }
      })
      endpoint.on('host.question.cancelled', ({ questionId }) => {
        if (!questions.delete(questionId)) {
          cancelledQuestionsEarly.add(questionId)
          return
        }
        options.cancelQuestion?.(sessionId, questionId)
      })

      endpoint.on('host.event', ({ event }) => {
        if (state !== 'running' && state !== 'starting') return
        if (event.sessionId !== sessionId) {
          options.onError?.(
            new RpcError('rpc.invalid_params', { expected: sessionId, actual: event.sessionId }),
          )
          return
        }
        try {
          options.events.publish([compactionWithRange(options.events, sessionId, event)])
        } catch (e) {
          options.onError?.(e)
        }
      })

      const scheduleHeartbeat = () => {
        heartbeat = setTimeout(() => {
          heartbeat = undefined
          endpoint.request('host.heartbeat', {}, { timeoutMs: heartbeatTimeoutMs }).then(
            () => {
              if (state === 'running') scheduleHeartbeat()
            },
            () => {
              if (state === 'running') crash(HostErrorCode.Unresponsive)
            },
          )
        }, heartbeatIntervalMs)
      }

      // 握手与初始化在总时限内完成；主进程侧的沙箱探测与凭据解析与子进程握手并行进行。
      const startAt = now()
      let phase: 'endpoint.ready' | 'resolve' | 'host.init' = 'endpoint.ready'
      const started = (async () => {
        const readyPromise = endpoint.ready.then(() => {
          if (phase === 'endpoint.ready') phase = 'resolve'
        })
        const [, sandbox, credential] = await Promise.all([
          readyPromise,
          options.resolveSandbox?.(),
          options.resolveCredential?.(init.model),
        ])
        const modelConfig = options.resolveModelConfig?.(init.model, sessionId)
        const permissionRules = options.resolvePermissionRules?.(sessionId, init.agent)
        const permissionMode = options.resolvePermissionMode?.(sessionId)
        const checkpoints = options.resolveCheckpoints?.(sessionId)
        const git = options.resolveGit?.()
        const instructions = options.resolveInstructions?.()
        const hooks = options.resolveHooks?.(sessionId)
        const shell = options.resolveShell?.()
        const safeMode = options.resolveSafeMode?.()
        const mcpTools = options.resolveMcpTools?.(sessionId, init.agent)
        const mcpToolLoading = options.resolveMcpToolLoading?.()
        const agentDefinition = options.resolveAgentDefinition?.(init.agent, sessionId)
        const artifactsDir = options.resolveArtifactsDir?.(sessionId)
        const secondaryRoots = options.resolveSecondaryRoots?.(sessionId)
        phase = 'host.init'
        await options.prepareSandboxNetworkAudit?.(sessionId, init.runId)
        await endpoint.request(
          'host.init',
          {
            ...init,
            ...(artifactsDir ? { artifactsDir } : {}),
            ...(secondaryRoots && secondaryRoots.length > 0
              ? { secondaryRoots: [...secondaryRoots] }
              : {}),
            ...(agentDefinition ? { agentDefinition } : {}),
            ...(credential ? { credential: { apiKey: credential.apiKey } } : {}),
            ...(modelConfig ? { modelConfig } : {}),
            ...(permissionRules ? { permissionRules } : {}),
            ...(permissionMode ? { permissionMode } : {}),
            ...(checkpoints
              ? {
                  checkpoints: {
                    ...checkpoints,
                    ...(checkpoints.secondary && checkpoints.secondary.length > 0
                      ? {
                          secondary: [...checkpoints.secondary].map((folder) => ({
                            path: folder.path,
                            gitDir: folder.gitDir,
                            ref: folder.ref,
                          })),
                        }
                      : {}),
                  },
                }
              : {}),
            ...(git ? { git: { binary: git.binary, ...(git.env ? { env: git.env } : {}) } } : {}),
            ...(instructions ? { instructions } : {}),
            ...(hooks && hooks.length > 0 ? { hooks: [...hooks] } : {}),
            ...(shell ? { shell } : {}),
            ...(safeMode ? { safeMode } : {}),
            ...(sandbox ? { sandbox } : {}),
            ...(mcpTools && mcpTools.length > 0 ? { mcpTools: [...mcpTools] } : {}),
            ...(mcpToolLoading ? { mcpToolLoading } : {}),
          },
          { timeoutMs: startTimeoutMs },
        )
      })()
      let startTimer: Timer | undefined
      const timedOut = new Promise<never>((_, reject) => {
        startTimer = setTimeout(
          () =>
            reject(
              new RpcError('rpc.timeout', {
                timeoutMs: startTimeoutMs,
                phase,
                elapsedMs: now() - startAt,
              }),
            ),
          startTimeoutMs,
        )
      })
      const exitedEarly = exited.then(() => {
        throw new RpcError(HostErrorCode.Exited)
      })
      exitedEarly.catch(() => undefined)
      timedOut.catch(() => undefined)
      try {
        await Promise.race([started, timedOut, exitedEarly])
      } catch (cause) {
        options.onError?.(cause)
        const params: ErrorInfo['params'] =
          cause instanceof RpcError ? { cause: cause.code } : undefined
        if (state === 'starting') crash(HostErrorCode.StartFailed, params)
        started.catch(() => undefined)
        throw new RpcError(HostErrorCode.StartFailed)
      } finally {
        clearTimeout(startTimer)
      }

      state = 'running'
      scheduleHeartbeat()

      const call = async (
        method: 'host.prompt' | 'host.abort',
        params: object,
        o?: RequestOptions,
      ) => {
        await endpoint.request(method, params as never, o)
      }

      return {
        sessionId,
        runId,
        pid: proc.pid,
        state: () => state,
        prompt: (params) => call('host.prompt', params),
        abort: (reason) => call('host.abort', { reason }),
        compact: async () => {
          const result = await endpoint.request('host.compact', {}, { timeoutMs: 120_000 })
          return result.compacted
        },
        async refreshPermissions() {
          if (state !== 'running' || !options.resolvePermissionRules) return
          const permissionMode = options.resolvePermissionMode?.(sessionId)
          await endpoint.request('host.permissions.update', {
            rules: options.resolvePermissionRules(sessionId, init.agent),
            ...(permissionMode ? { permissionMode } : {}),
          })
        },
        async refreshHooks() {
          if (state !== 'running' || !options.resolveHooks) return
          const hooks = options.resolveHooks(sessionId)
          await endpoint.request('host.hooks.reload', { hooks: hooks ? [...hooks] : [] })
        },
        exited,
        stop() {
          if (stopping) return stopping
          if (state !== 'running') return (stopping = exited)
          state = 'stopping'
          if (heartbeat !== undefined) clearTimeout(heartbeat)
          const force = setTimeout(() => finish({ reason: 'stopped' }), shutdownTimeoutMs)
          endpoint
            .request('host.shutdown', {}, { timeoutMs: shutdownTimeoutMs })
            .catch(() => finish({ reason: 'stopped' }))
          stopping = exited.finally(() => clearTimeout(force))
          return stopping
        },
      }
    },
  }
}
