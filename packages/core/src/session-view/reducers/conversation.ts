import type { PersistedEvent } from '@cairn/protocol'
import { canTransition } from '../../run-state.js'
import { rewindView } from '../rewind.js'
import {
  ZERO_USAGE,
  anchorGoalMessage,
  attachPendingUserMessage,
  endTurn,
  meta,
  newTurn,
  trackGoalTurn,
  updateRun,
  updateTool,
  updateTurn,
  upsertMessage,
} from '../shared.js'
import type {
  CheckpointView,
  DelegationView,
  RestoreView,
  RunView,
  SessionView,
  ToolCallView,
} from '../types.js'

/**
 * 运行中止、中断、失败或释放后，它自己作为子运行的委派、以及它发起的子委派都不会再收到
 * `run.child.completed`（宿主崩溃、用户停止、关闭会话）。把仍未收尾的委派就地收尾，
 * 避免界面永远显示“运行中”。
 */
function finishOpenDelegations(
  view: SessionView,
  runId: string,
  status: NonNullable<DelegationView['completed']>['status'],
): SessionView | undefined {
  let touched = false
  const delegations = view.delegations.map((item) => {
    if (item.completed !== undefined || (item.childRunId !== runId && item.parentRunId !== runId)) {
      return item
    }
    touched = true
    return {
      ...item,
      completed: {
        status,
        summary: undefined,
        usage: undefined,
        changeSetId: undefined,
        issues: undefined,
      },
    }
  })
  return touched ? { ...view, delegations } : undefined
}

export function reduceConversation(
  view: SessionView,
  event: PersistedEvent,
): SessionView | undefined {
  switch (event.type) {
    case 'session.created': {
      if (view.info) return undefined
      const { projectId, projectPath, workspacePath, title, model } = event.payload
      return {
        ...view,
        info: {
          projectId,
          projectPath,
          workspacePath,
          title,
          model,
          thinkingLevel: undefined,
          team: undefined,
          createdAt: event.ts,
        },
      }
    }
    case 'session.renamed':
      return view.info ? { ...view, info: { ...view.info, title: event.payload.title } } : undefined
    case 'session.model.changed':
      return view.info ? { ...view, info: { ...view.info, model: event.payload.model } } : undefined
    case 'session.team.changed': {
      if (!view.info) return undefined
      const team = event.payload.team
      const previous = view.teamChanges?.at(-1)?.team
      const unchanged =
        previous === undefined || team === undefined
          ? previous === team
          : previous.teamId === team.teamId && previous.version === team.version
      return {
        ...view,
        info: { ...view.info, team },
        ...(unchanged
          ? {}
          : { teamChanges: [...(view.teamChanges ?? []), { seq: event.seq, team }] }),
      }
    }
    case 'session.thinkingLevel.changed':
      return view.info
        ? { ...view, info: { ...view.info, thinkingLevel: event.payload.thinkingLevel } }
        : undefined
    case 'session.archived':
      return { ...view, archived: true }
    case 'session.unarchived':
      return { ...view, archived: false }
    case 'checkpoint.created': {
      const checkpoint: CheckpointView = {
        checkpointId: event.payload.checkpointId,
        reason: event.payload.reason,
        seq: event.seq,
        runId: event.runId,
        turnId: event.turnId,
        createdAt: event.ts,
        skippedLarge: event.payload.skippedLarge ?? [],
        nestedRepos: event.payload.nestedRepos ?? [],
        warnings: event.payload.warnings ?? '',
      }
      return { ...view, checkpoints: [...view.checkpoints, checkpoint] }
    }
    case 'checkpoint.restored': {
      const restore: RestoreView = {
        checkpointId: event.payload.checkpointId,
        seq: event.seq,
        ts: event.ts,
      }
      return { ...view, restores: [...view.restores, restore] }
    }
    case 'session.crashed':
      return { ...view, crash: event.payload.error }

    case 'run.created': {
      if (view.runs[event.runId]) return undefined
      const run: RunView = {
        runId: event.runId,
        parentRunId: event.parentRunId,
        ...event.payload,
        state: 'idle',
        createdAt: event.ts,
        seq: event.seq,
        turn: undefined,
        usage: ZERO_USAGE,
      }
      return {
        ...view,
        runs: { ...view.runs, [run.runId]: run },
        runOrder: [...view.runOrder, run.runId],
      }
    }
    case 'run.state.changed': {
      const next = updateRun(view, event.runId, (run) =>
        canTransition(run.state, event.payload.to)
          ? { ...run, state: event.payload.to }
          : undefined,
      )
      if (event.payload.to !== 'interrupted') return next
      return finishOpenDelegations(next ?? view, event.runId, 'aborted') ?? next
    }
    case 'run.disposed': {
      const next = updateRun(view, event.runId, (run) =>
        run.state === 'disposed' ? undefined : { ...run, state: 'disposed' },
      )
      return finishOpenDelegations(next ?? view, event.runId, 'aborted') ?? next
    }

    case 'run.delegated': {
      if (view.delegations.some((item) => item.childRunId === event.payload.childRunId)) {
        return undefined
      }
      const delegation: DelegationView = {
        childRunId: event.payload.childRunId,
        parentRunId: event.runId,
        agent: event.payload.agent,
        task: event.payload.task,
        workspace: event.payload.workspace,
        workspacePath: event.payload.workspacePath,
        turnId: event.turnId,
        createdAt: event.ts,
        completed: undefined,
      }
      return { ...view, delegations: [...view.delegations, delegation] }
    }
    case 'run.child.completed': {
      const index = view.delegations.findIndex(
        (item) => item.childRunId === event.payload.childRunId,
      )
      if (index < 0) return undefined
      const current = view.delegations[index]!
      const completed: DelegationView['completed'] = {
        status: event.payload.status,
        summary: event.payload.summary,
        usage: event.payload.usage,
        changeSetId: event.payload.changeSetId,
        issues: event.payload.issues,
      }
      return {
        ...view,
        delegations: view.delegations.with(index, { ...current, completed }),
      }
    }

    case 'turn.started': {
      const { turnId } = event
      if (turnId === undefined) return undefined
      const loaded = event.payload.context?.agentsMd
      const withTurn = updateRun(view, event.runId, (run) =>
        run.turn?.turnId === turnId ? undefined : { ...run, turn: newTurn(turnId, event.ts) },
      )
      const next = attachPendingUserMessage(withTurn ?? view, event.runId, turnId)
      let result: SessionView | undefined
      // 重复的 turn.started，而且标记不用变：只推进 seq
      if (next !== view || view.agentsMd !== undefined || loaded !== undefined) {
        const { agentsMd: _previous, ...rest } = next
        result = {
          ...rest,
          crash: undefined,
          ...(loaded ? { agentsMd: { lines: loaded.lines, truncated: loaded.truncated } } : {}),
        }
      }
      return trackGoalTurn(result ?? view, event) ?? result
    }
    case 'turn.completed':
      return endTurn(view, event, { status: 'completed', durationMs: event.payload.durationMs })
    case 'turn.aborted': {
      const ended = endTurn(view, event, {
        status: 'aborted',
        abortReason: event.payload.reason,
      })
      return finishOpenDelegations(ended ?? view, event.runId, 'aborted') ?? ended
    }
    case 'turn.failed': {
      const ended = endTurn(view, event, {
        status: 'failed',
        error: event.payload.error,
        retryable: event.payload.retryable,
      })
      // 限额触发的失败会先写 turn.limit_reached，委派结果按限额回报。
      const status =
        view.runs[event.runId]?.turn?.limitReached !== undefined ? 'limit_reached' : 'failed'
      return finishOpenDelegations(ended ?? view, event.runId, status) ?? ended
    }
    case 'turn.limit_reached':
      return updateTurn(view, event, (turn) =>
        turn.status === 'running' ? { ...turn, limitReached: { ...event.payload } } : undefined,
      )
    case 'model.retry':
      return updateTurn(view, event, (turn) =>
        turn.status === 'running'
          ? { ...turn, retry: { ...event.payload, at: event.ts } }
          : undefined,
      )

    case 'step.started': {
      const { stepId } = event
      if (stepId === undefined) return undefined
      return updateTurn(view, event, (turn) =>
        turn.status !== 'running' || turn.step?.stepId === stepId
          ? undefined
          : {
              ...turn,
              retry: undefined,
              stepCount: turn.stepCount + 1,
              step: {
                stepId,
                model: event.payload.model,
                status: 'running',
                startedAt: event.ts,
                finishReason: undefined,
                durationMs: undefined,
              },
            },
      )
    }
    case 'step.completed':
      return updateTurn(view, event, (turn) => {
        const { step } = turn
        if (!step || step.stepId !== event.stepId || step.status !== 'running') return undefined
        const { finishReason, durationMs } = event.payload
        return { ...turn, step: { ...step, status: 'completed', finishReason, durationMs } }
      })

    case 'message.user': {
      // 只借用正在进行的轮次，避免把下一轮输入误挂到上一轮已完成的消息上。
      // 正常顺序是 message.user 先落库、turn.started 后到；宿主恢复等情况下也可能反过来。
      const run = view.runs[event.runId]
      const turnId = event.turnId ?? (run?.turn?.status === 'running' ? run.turn.turnId : undefined)
      const next = upsertMessage(view, {
        role: 'user',
        ...meta(event, event.payload.messageId, turnId),
        content: event.payload.content,
        ...(event.payload.origin !== undefined ? { origin: event.payload.origin } : {}),
        ...(event.payload.goalId !== undefined ? { goalId: event.payload.goalId } : {}),
        mentions: event.payload.mentions ?? [],
        skills: event.payload.skills ?? [],
        agents: event.payload.agents ?? [],
      })
      return anchorGoalMessage(next, event.seq, event.payload.origin)
    }
    case 'message.assistant.completed': {
      const { messageId, content, reasoning, toolCalls, model, incomplete } = event.payload
      return upsertMessage(view, {
        role: 'assistant',
        ...meta(event, messageId),
        content,
        reasoning,
        toolCalls: toolCalls ?? [],
        model,
        incomplete: incomplete ?? false,
      })
    }

    case 'conversation.rewound':
      return rewindView(view, event)

    case 'tool.requested': {
      const { toolCallId, name, input } = event.payload
      if (view.tools[toolCallId]) return undefined
      const tool: ToolCallView = {
        toolCallId,
        runId: event.runId,
        turnId: event.turnId,
        name,
        input,
        status: 'requested',
        requestedAt: event.ts,
        output: undefined,
        display: undefined,
        sandbox: undefined,
        truncated: false,
        error: undefined,
        cancelReason: undefined,
        durationMs: undefined,
      }
      return { ...view, tools: { ...view.tools, [toolCallId]: tool } }
    }
    case 'tool.started':
      return updateTool(view, event.payload.toolCallId, (tool) =>
        tool.status === 'running'
          ? tool
          : { ...tool, status: 'running', sandbox: event.payload.sandbox ?? tool.sandbox },
      )
    case 'tool.completed': {
      const { toolCallId, output, truncated, durationMs, display } = event.payload
      return updateTool(view, toolCallId, (tool) => ({
        ...tool,
        status: 'completed',
        output,
        display,
        sandbox: display?.sandbox ?? tool.sandbox,
        truncated: truncated ?? false,
        durationMs,
      }))
    }
    case 'tool.failed':
      return updateTool(view, event.payload.toolCallId, (tool) => ({
        ...tool,
        status: 'failed',
        error: event.payload.error,
      }))
    case 'tool.cancelled':
      return updateTool(view, event.payload.toolCallId, (tool) => ({
        ...tool,
        status: 'cancelled',
        cancelReason: event.payload.reason,
      }))
    default:
      return undefined
  }
}
