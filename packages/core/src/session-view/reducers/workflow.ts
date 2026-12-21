import type { PersistedEvent } from '@cairn/protocol'
import {
  ZERO_USAGE,
  addGoal,
  addUsage,
  applyStepProgress,
  openGoal,
  proposePlan,
  resolvePlan,
  resolveTaskList,
  revisedItemViews,
  stepsFrom,
  updateGoal,
  updateRun,
} from '../shared.js'
import type {
  ArtifactRecordView,
  GoalView,
  HookExecutionView,
  PipelineStageView,
  PipelineView,
  ReviewLoopView,
  ReviewRoundView,
  SessionView,
  TaskListView,
} from '../types.js'
import { EventTypes } from '@cairn/protocol'

export function reduceWorkflow(view: SessionView, event: PersistedEvent): SessionView | undefined {
  switch (event.type) {
    case EventTypes.PLAN_PROPOSED:
      return proposePlan(view, event)
    case EventTypes.PLAN_APPROVED:
      return resolvePlan(view, event.payload.planId, (plan) => {
        if (plan.status !== 'proposed') return undefined
        const content = event.payload.content ?? plan.content
        return {
          ...plan,
          content,
          steps: stepsFrom(content, plan.steps),
          status: 'approved',
        }
      })
    case EventTypes.PLAN_REJECTED:
      return resolvePlan(view, event.payload.planId, (plan) => {
        if (plan.status !== 'proposed') return undefined
        return {
          ...plan,
          status: 'rejected',
          ...(event.payload.feedback ? { feedback: event.payload.feedback } : {}),
        }
      })
    case EventTypes.PLAN_STEPS_REVISED:
      return resolvePlan(view, event.payload.planId, (plan) => {
        if (plan.status !== 'approved') return undefined
        const content = { ...plan.content, steps: event.payload.steps, markdown: '' }
        return { ...plan, content, steps: stepsFrom(content, plan.steps) }
      })
    case EventTypes.PLAN_STEP_UPDATED:
      return resolvePlan(view, event.payload.planId, (plan) => {
        if (plan.status !== 'approved') return undefined
        // 修订后步骤位置可能变了：有 id 时按 id 定位，旧事件没有 id 才用 index。
        const index =
          event.payload.stepId === undefined
            ? event.payload.stepIndex
            : plan.steps.findIndex((step) => step.id === event.payload.stepId)
        const current = plan.steps[index]
        if (index < 0 || !current) return undefined
        return {
          ...plan,
          steps: applyStepProgress(plan.steps, index, event.payload.status, event.payload.note),
        }
      })

    case EventTypes.TASKLIST_CREATED: {
      const { listId, title, source, planId, items } = event.payload
      if (view.taskLists.some((list) => list.listId === listId)) return undefined
      if (new Set(items.map((item) => item.itemId)).size !== items.length) return undefined
      const list: TaskListView = {
        listId,
        title,
        source,
        ...(planId ? { planId } : {}),
        items: items.map((item) => ({
          itemId: item.itemId,
          title: item.title,
          status: 'pending',
        })),
        closed: false,
        seq: event.seq,
        runId: event.runId,
        ...(event.turnId ? { turnId: event.turnId } : {}),
      }
      return { ...view, taskLists: [...view.taskLists, list] }
    }
    case EventTypes.TASKLIST_ITEMS_REVISED:
      return resolveTaskList(view, event.payload.listId, (list) => {
        if (list.closed) return undefined
        const { items } = event.payload
        if (new Set(items.map((item) => item.itemId)).size !== items.length) return undefined
        return { ...list, items: revisedItemViews(list.items, items) }
      })
    case EventTypes.TASKLIST_ITEM_UPDATED:
      return resolveTaskList(view, event.payload.listId, (list) => {
        if (list.closed) return undefined
        const index = list.items.findIndex((item) => item.itemId === event.payload.itemId)
        const current = list.items[index]
        if (!current) return undefined
        return {
          ...list,
          items: applyStepProgress(list.items, index, event.payload.status, event.payload.note),
        }
      })
    case EventTypes.TASKLIST_CLOSED:
      return resolveTaskList(view, event.payload.listId, (list) =>
        list.closed ? undefined : { ...list, closed: true },
      )

    case EventTypes.GOAL_CREATED: {
      const { goalId, condition } = event.payload
      if (view.goals[goalId] !== undefined || openGoal(view) !== undefined) return undefined
      const goal: GoalView = {
        goalId,
        condition,
        conditionUpdates: [{ seq: event.seq, condition }],
        status: 'active',
        seq: event.seq,
        createdAt: event.ts,
        initialMessageSeq: undefined,
        activeMs: 0,
        activeSince: event.ts,
        turnIds: [],
        evaluations: [],
        lifecycle: [{ seq: event.seq, at: event.ts, kind: 'created' }],
        pauseReason: undefined,
        pauseDetail: undefined,
        endReason: undefined,
        endDetail: undefined,
        endedAt: undefined,
        endedTurnId: undefined,
      }
      return addGoal(view, goal)
    }
    case EventTypes.GOAL_CONDITION_UPDATED: {
      const { condition } = event.payload
      return updateGoal(view, event.payload.goalId, (goal) => {
        if (goal.status === 'ended') return undefined
        if (goal.condition === condition) return undefined
        return {
          ...goal,
          condition,
          conditionUpdates: [...goal.conditionUpdates, { seq: event.seq, condition }],
        }
      })
    }
    case EventTypes.GOAL_PAUSED: {
      const { reason, detail } = event.payload
      return updateGoal(view, event.payload.goalId, (goal) => {
        if (goal.status !== 'active') return undefined
        const elapsed =
          goal.activeSince === undefined ? 0 : Math.max(0, event.ts - goal.activeSince)
        return {
          ...goal,
          status: 'paused',
          activeMs: goal.activeMs + elapsed,
          activeSince: undefined,
          pauseReason: reason,
          pauseDetail: detail,
          lifecycle: [
            ...goal.lifecycle,
            {
              seq: event.seq,
              at: event.ts,
              kind: 'paused',
              reason,
              ...(detail !== undefined ? { detail } : {}),
            },
          ],
        }
      })
    }
    case EventTypes.GOAL_RESUMED:
      return updateGoal(view, event.payload.goalId, (goal) => {
        if (goal.status !== 'paused') return undefined
        return {
          ...goal,
          status: 'active',
          activeSince: event.ts,
          pauseReason: undefined,
          pauseDetail: undefined,
          lifecycle: [...goal.lifecycle, { seq: event.seq, at: event.ts, kind: 'resumed' }],
        }
      })
    case EventTypes.GOAL_EVALUATED: {
      const { goalId, verdict, reason, evidence, model } = event.payload
      return updateGoal(view, goalId, (goal) => {
        if (goal.status === 'ended') return undefined
        if (
          event.turnId !== undefined &&
          goal.evaluations.some((item) => item.turnId === event.turnId)
        ) {
          return undefined
        }
        return {
          ...goal,
          evaluations: [
            ...goal.evaluations,
            {
              turnId: event.turnId,
              verdict,
              reason,
              evidence: evidence ?? [],
              model,
              seq: event.seq,
              at: event.ts,
            },
          ],
        }
      })
    }
    case EventTypes.GOAL_ENDED:
      return updateGoal(view, event.payload.goalId, (goal) => {
        if (goal.status === 'ended') return undefined
        const { reason, detail, turns, durationMs, tokens } = event.payload
        return {
          ...goal,
          status: 'ended',
          activeMs: durationMs,
          activeSince: undefined,
          endReason: reason,
          endDetail: detail,
          endedAt: event.ts,
          endedTurnId: event.turnId,
          lifecycle: [
            ...goal.lifecycle,
            {
              seq: event.seq,
              at: event.ts,
              kind: 'ended',
              reason,
              turns,
              durationMs,
              ...(tokens !== undefined ? { tokens } : {}),
              ...(detail !== undefined ? { detail } : {}),
            },
          ],
        }
      })

    case EventTypes.MEMORY_PROPOSED: {
      const { memoryId, scope, content, sourceAgentId, silent } = event.payload
      if (view.memoryProposals.some((item) => item.memoryId === memoryId)) return undefined
      return {
        ...view,
        memoryProposals: [
          ...view.memoryProposals,
          {
            memoryId,
            scope,
            content,
            sourceAgentId,
            runId: event.runId,
            createdAt: event.ts,
            ...(silent === true ? { silent: true } : {}),
          },
        ],
      }
    }

    case EventTypes.TEAM_REVIEW_ROUND: {
      const { reviewId, round, makerRunId, checkerRunId, verdict, feedback } = event.payload
      const entry: ReviewRoundView = {
        round,
        makerRunId,
        checkerRunId,
        verdict,
        ...(feedback === undefined ? {} : { feedback }),
      }
      const existing = view.reviewLoops.find((item) => item.reviewId === reviewId)
      if (existing) {
        if (existing.rounds.some((item) => item.round === round)) return undefined
        return {
          ...view,
          reviewLoops: view.reviewLoops.map((item) =>
            item.reviewId === reviewId ? { ...item, rounds: [...item.rounds, entry] } : item,
          ),
        }
      }
      return {
        ...view,
        reviewLoops: [
          ...view.reviewLoops,
          {
            reviewId,
            runId: event.runId,
            turnId: event.turnId,
            seq: event.seq,
            rounds: [entry],
            status: undefined,
            summary: undefined,
          },
        ],
      }
    }
    case EventTypes.TEAM_REVIEW_COMPLETED: {
      const { reviewId, status, summary } = event.payload
      const completed = (item: ReviewLoopView): ReviewLoopView => ({
        ...item,
        status,
        ...(summary === undefined ? {} : { summary }),
      })
      const existing = view.reviewLoops.find((item) => item.reviewId === reviewId)
      if (existing) {
        return {
          ...view,
          reviewLoops: view.reviewLoops.map((item) =>
            item.reviewId === reviewId ? completed(item) : item,
          ),
        }
      }
      // 第一轮就失败（maker 或 checker 没拿到判定）时不会发出轮次事件，完成事件要能补出这段循环。
      return {
        ...view,
        reviewLoops: [
          ...view.reviewLoops,
          completed({
            reviewId,
            runId: event.runId,
            turnId: event.turnId,
            seq: event.seq,
            rounds: [],
            status: undefined,
            summary: undefined,
          }),
        ],
      }
    }

    case EventTypes.TEAM_PIPELINE_STAGE: {
      const { pipelineId, stage, agentRunId, status, summary } = event.payload
      const entry: PipelineStageView = {
        stage,
        agentRunId,
        status,
        ...(summary === undefined ? {} : { summary }),
      }
      const existing = view.pipelineRuns.find((item) => item.pipelineId === pipelineId)
      if (existing) {
        if (existing.stages.some((item) => item.stage === stage)) return undefined
        return {
          ...view,
          pipelineRuns: view.pipelineRuns.map((item) =>
            item.pipelineId === pipelineId ? { ...item, stages: [...item.stages, entry] } : item,
          ),
        }
      }
      return {
        ...view,
        pipelineRuns: [
          ...view.pipelineRuns,
          {
            pipelineId,
            runId: event.runId,
            turnId: event.turnId,
            seq: event.seq,
            stages: [entry],
            status: undefined,
            skipped: [],
            summary: undefined,
          },
        ],
      }
    }
    case EventTypes.TEAM_PIPELINE_COMPLETED: {
      const { pipelineId, status, skipped, summary } = event.payload
      const completed = (item: PipelineView): PipelineView => ({
        ...item,
        status,
        skipped,
        ...(summary === undefined ? {} : { summary }),
      })
      const existing = view.pipelineRuns.find((item) => item.pipelineId === pipelineId)
      if (existing) {
        return {
          ...view,
          pipelineRuns: view.pipelineRuns.map((item) =>
            item.pipelineId === pipelineId ? completed(item) : item,
          ),
        }
      }
      // 一个阶段都没跑（例如阶段列表非法）时补出这条流水线，界面仍能看到失败原因。
      return {
        ...view,
        pipelineRuns: [
          ...view.pipelineRuns,
          completed({
            pipelineId,
            runId: event.runId,
            turnId: event.turnId,
            seq: event.seq,
            stages: [],
            status: undefined,
            skipped: [],
            summary: undefined,
          }),
        ],
      }
    }

    // 确认、忽略、删除都会让提议从界面上消失；`auto` 写入只有 accepted，没有提议可移除。

    case EventTypes.MEMORY_ACCEPTED:
    case EventTypes.MEMORY_REJECTED:
    case EventTypes.MEMORY_DELETED: {
      const remaining = view.memoryProposals.filter(
        (item) => item.memoryId !== event.payload.memoryId,
      )
      return remaining.length === view.memoryProposals.length
        ? undefined
        : { ...view, memoryProposals: remaining }
    }

    case EventTypes.ARTIFACT_WRITTEN: {
      const { path, size, mimeType, sha256, source, toolCallId } = event.payload
      const record: ArtifactRecordView = {
        path,
        size,
        mimeType,
        sha256,
        source,
        runId: event.runId,
        updatedAt: event.ts,
        seq: event.seq,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
        ...(toolCallId === undefined ? {} : { toolCallId }),
      }
      const previous = view.artifacts ?? []
      const filtered = previous.filter((item) => item.path !== path)
      return { ...view, artifacts: [...filtered, record] }
    }

    case EventTypes.SESSION_BRIEF_UPDATED: {
      const content = event.payload.content.trim()
      if (!content) {
        if (!view.brief) return undefined
        const { brief: _brief, ...rest } = view
        return rest
      }
      if (view.brief?.content === content && view.brief.editedBy === event.payload.editedBy) {
        return undefined
      }
      return { ...view, brief: { content, editedBy: event.payload.editedBy } }
    }

    case EventTypes.CONTEXT_COMPACTED: {
      const { summary, tokensAfter, degraded, omittedToolCallIds } = event.payload
      const dropping = degraded === true || (omittedToolCallIds?.length ?? 0) > 0
      return {
        ...view,
        ...(tokensAfter === undefined ? {} : { contextTokens: tokensAfter }),
        ...(!degraded && summary.trim() !== '' ? { compaction: { summary, seq: event.seq } } : {}),
        ...(view.toolOutputOmitted || !dropping ? {} : { toolOutputOmitted: { seq: event.seq } }),
      }
    }

    case EventTypes.USAGE_REPORTED: {
      const usage = event.payload.usage
      const withRun = updateRun(view, event.runId, (run) => ({
        ...run,
        usage: addUsage(run.usage, usage),
      }))
      const turnId = event.turnId
      return {
        ...(withRun ?? view),
        usage: addUsage(view.usage, usage),
        contextTokens: event.payload.auxiliary
          ? view.contextTokens
          : usage.inputTokens + usage.outputTokens,
        ...(turnId === undefined
          ? {}
          : {
              usageByTurn: {
                ...view.usageByTurn,
                [turnId]: addUsage(view.usageByTurn[turnId] ?? ZERO_USAGE, usage),
              },
            }),
      }
    }

    case EventTypes.HOOK_STARTED: {
      const { hookExecutionId, hookId, eventName, scope, toolCallId, toolName } = event.payload
      const existing = view.hookExecutions ?? []
      if (existing.some((item) => item.hookExecutionId === hookExecutionId)) return undefined
      const entry: HookExecutionView = {
        hookExecutionId,
        hookId,
        eventName,
        scope,
        status: 'running',
        ...(toolCallId === undefined ? {} : { toolCallId }),
        ...(toolName === undefined ? {} : { toolName }),
        seq: event.seq,
        runId: event.runId,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
      }
      return { ...view, hookExecutions: [...existing, entry] }
    }

    case EventTypes.HOOK_FINISHED: {
      const {
        hookExecutionId,
        hookId,
        eventName,
        scope,
        decision,
        durationMs,
        exitCode,
        reasonSummary,
        toolCallId,
        toolName,
        limitReached,
      } = event.payload
      const existing = view.hookExecutions ?? []
      const index = existing.findIndex((item) => item.hookExecutionId === hookExecutionId)
      const finished: HookExecutionView = {
        hookExecutionId,
        hookId,
        eventName,
        scope,
        status: decision,
        durationMs,
        ...(exitCode === undefined ? {} : { exitCode }),
        ...(reasonSummary === undefined ? {} : { reasonSummary }),
        ...(toolCallId === undefined ? {} : { toolCallId }),
        ...(toolName === undefined ? {} : { toolName }),
        ...(limitReached === undefined ? {} : { limitReached }),
        seq: index >= 0 ? existing[index]!.seq : event.seq,
        runId: event.runId,
        ...(event.turnId === undefined ? {} : { turnId: event.turnId }),
      }
      const next =
        index >= 0
          ? [...existing.slice(0, index), finished, ...existing.slice(index + 1)]
          : [...existing, finished]
      return { ...view, hookExecutions: next }
    }

    default:
      return undefined
  }
}
