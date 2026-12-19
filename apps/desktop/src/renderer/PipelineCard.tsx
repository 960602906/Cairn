/**
 * 流水线进度卡片（M7-08）：按依赖执行的固定阶段，显示每个阶段的状态、跳过项与结局。
 * 阶段摘要保持简洁：JSON 信封只展示可读 summary；完整 output 经侧栏查看。
 */
import { Check, CircleSlash, Clock, ListChecks, Maximize2, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { PipelineStageView, PipelineView } from '@cairn/core'
import { Markdown } from './Markdown.js'
import {
  parseStructuredPayload,
  StructuredPayloadInline,
  readableCardText,
  sameReadableCardText,
  type StructuredPayload,
} from './StructuredReviewResult.js'
import { Badge, IconButton, type BadgeTone, cn } from './ui/index.js'

const statusTone = (status: PipelineView['status'] | undefined): BadgeTone => {
  if (status === 'completed') return 'ok'
  if (status === 'failed' || status === 'stopped') return 'danger'
  if (status === 'limit_reached') return 'warn'
  return 'sunk2'
}

function StageIcon({ status }: { readonly status: PipelineStageView['status'] }) {
  if (status === 'completed') return <Check aria-hidden className="size-3.5 text-ok" />
  if (status === 'failed') return <X aria-hidden className="size-3.5 text-danger" />
  if (status === 'limit_reached') return <Clock aria-hidden className="size-3.5 text-warn" />
  return (
    <CircleSlash
      aria-hidden
      className={cn('size-3.5', status === 'aborted' ? 'text-muted' : 'text-faint')}
    />
  )
}

function StageSummary({
  text,
  onOpenDetail,
}: {
  readonly text: string
  readonly onOpenDetail?: ((payload: StructuredPayload) => void) | undefined
}) {
  const payload = parseStructuredPayload(text)
  if (payload) {
    return <StructuredPayloadInline text={text} onOpenDetail={onOpenDetail} />
  }
  return (
    <div className="min-w-0 flex-1 overflow-x-auto text-muted [&_h1]:mt-2 [&_h1]:mb-1 [&_h1]:text-ui [&_h2]:mt-2 [&_h2]:mb-1 [&_h2]:text-ui [&_h3]:mt-1.5 [&_h3]:mb-1 [&_h3]:text-note [&_p]:my-1 [&_pre]:my-1.5 [&_table]:my-1.5 [&_ul]:my-1 [&_ol]:my-1">
      <Markdown text={readableCardText(text)} codeWrap />
    </div>
  )
}

export function PipelineCard({
  pipeline,
  onOpenDetail,
  onOpenRun,
}: {
  readonly pipeline: PipelineView
  readonly onOpenDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const total = pipeline.stages.length + pipeline.skipped.length
  const completed = pipeline.stages.filter((stage) => stage.status === 'completed').length
  const lastStageSummary = pipeline.stages.at(-1)?.summary
  const showFooter =
    pipeline.summary !== undefined &&
    pipeline.summary !== '' &&
    !(lastStageSummary !== undefined && sameReadableCardText(pipeline.summary, lastStageSummary))
  return (
    <section
      aria-label={t('pipeline.title')}
      className="rounded-card bg-raise p-3 shadow-1"
      data-pipeline-id={pipeline.pipelineId}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <ListChecks aria-hidden className="size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 font-medium text-fg2">{t('pipeline.title')}</span>
        <span className="text-note text-muted">{t('pipeline.progress', { completed, total })}</span>
        <Badge tone={statusTone(pipeline.status)}>
          {pipeline.status === undefined
            ? t('pipeline.running')
            : t(`pipeline.status.${pipeline.status}`)}
        </Badge>
      </div>
      {pipeline.stages.length > 0 && (
        <ol className="mt-2 flex flex-col gap-2">
          {pipeline.stages.map((stage) => (
            <li key={stage.stage} className="flex items-start gap-2 text-note">
              <StageIcon status={stage.status} />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <span className="shrink-0 font-medium text-fg2">{stage.stage}</span>
                  <span className="shrink-0 text-faint">{t(`pipeline.stage.${stage.status}`)}</span>
                  {onOpenRun !== undefined && stage.agentRunId !== '' && (
                    <IconButton
                      label={t('delegation.openDetail')}
                      size="icon-sm"
                      className="ml-auto shrink-0"
                      onClick={() => onOpenRun(stage.agentRunId)}
                    >
                      <Maximize2 aria-hidden className="size-3" />
                    </IconButton>
                  )}
                </div>
                {stage.summary !== undefined && stage.summary !== '' && (
                  <div className="mt-1">
                    <StageSummary text={stage.summary} onOpenDetail={onOpenDetail} />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ol>
      )}
      {pipeline.skipped.length > 0 && (
        <p className="mt-2 text-note text-warn">
          {t('pipeline.skipped', { stages: pipeline.skipped.join('、') })}
        </p>
      )}
      {showFooter && pipeline.summary !== undefined && (
        <div className="mt-2 overflow-x-auto text-note text-muted [&_p]:my-1">
          <Markdown text={readableCardText(pipeline.summary)} codeWrap />
        </div>
      )}
    </section>
  )
}
