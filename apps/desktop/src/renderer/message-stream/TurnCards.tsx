/**
 * 一轮结束后的结果卡片：计划、审查循环与流水线。
 *
 * 用户消息后、助手尾注与流式尾部三处渲染的是同一组 props，抽到这里单点维护；
 * 尾部单元挂在 `<ol>` 下，需要用 `listItems` 包一层 `list-none` 去掉列表标记。
 */
import { Fragment, type ReactNode } from 'react'
import {
  planProgressSteps,
  type PipelineView,
  type PlanView,
  type ReviewLoopView,
  type SessionView,
} from '@cairn/core'
import { PipelineCard } from '../PipelineCard.js'
import { PlanSummaryCard } from '../PlanCard.js'
import { ReviewLoopCard } from '../ReviewLoopCard.js'
import type { StructuredPayload } from '../StructuredReviewResult.js'

export interface TurnCardsProps {
  readonly view: SessionView
  readonly plans: readonly PlanView[]
  readonly loops: readonly ReviewLoopView[]
  readonly pipelines: readonly PipelineView[]
  readonly onOpenPlan: (planId: string) => void
  readonly onOpenStructuredDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
  /** 处于 `<ol>` 里时给每张卡包一层 `list-none`。 */
  readonly listItems?: boolean
}

export function TurnCards({
  view,
  plans,
  loops,
  pipelines,
  onOpenPlan,
  onOpenStructuredDetail,
  onOpenRun,
  listItems = false,
}: TurnCardsProps) {
  const slot = (key: string, node: ReactNode) =>
    listItems ? (
      <div key={key} className="list-none">
        {node}
      </div>
    ) : (
      <Fragment key={key}>{node}</Fragment>
    )
  return (
    <>
      {plans.map((plan) =>
        slot(
          plan.planId,
          <PlanSummaryCard
            plan={plan}
            progressSteps={planProgressSteps(view, plan)}
            onOpen={onOpenPlan}
          />,
        ),
      )}
      {loops.map((loop) =>
        slot(
          loop.reviewId,
          <ReviewLoopCard
            loop={loop}
            onOpenDetail={onOpenStructuredDetail}
            onOpenRun={onOpenRun}
          />,
        ),
      )}
      {pipelines.map((pipeline) =>
        slot(
          pipeline.pipelineId,
          <PipelineCard
            pipeline={pipeline}
            onOpenDetail={onOpenStructuredDetail}
            onOpenRun={onOpenRun}
          />,
        ),
      )}
    </>
  )
}
