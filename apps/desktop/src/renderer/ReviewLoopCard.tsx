/**
 * 审查循环卡片（M7-07，团队模板的 `review-loop` 模式）：对话里显示每轮的 maker / checker
 * 判定与最终结局。轮次由 `team.review.round` 事件累积，结局来自 `team.review.completed`。
 *
 * 轮次正文保持简洁：能解析的 JSON 信封只展示可读摘要；完整 findings 经「在侧栏查看」打开。
 */
import { Repeat } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import type { ReviewLoopView } from '@cairn/core'
import { Markdown } from './Markdown.js'
import {
  bindOpenDetail,
  looksLikeStructuredJson,
  parseStructuredPayload,
  peekJsonStringField,
  readableCardText,
  sameReadableCardText,
  StructuredEnvelopeResult,
  StructuredReviewResult,
  type StructuredPayload,
} from './StructuredReviewResult.js'
import { Badge, type BadgeTone } from './ui/index.js'

function RoundBody({
  text,
  onOpenDetail,
}: {
  readonly text: string
  readonly onOpenDetail?: ((payload: StructuredPayload) => void) | undefined
}) {
  const payload = parseStructuredPayload(text)
  if (payload?.kind === 'review') {
    // 轮次行已有判定徽章，正文里不再重复 verdict。
    const { verdict: _omit, ...preview } = payload.review
    return (
      <StructuredReviewResult
        review={preview}
        compact
        onOpenDetail={bindOpenDetail(onOpenDetail, {
          kind: 'review',
          review: payload.review,
        })}
      />
    )
  }
  if (payload?.kind === 'envelope') {
    return (
      <StructuredEnvelopeResult
        envelope={payload.envelope}
        compact
        onOpenDetail={bindOpenDetail(onOpenDetail, payload)}
      />
    )
  }
  // 截断/残缺 JSON：至少抽出 summary，绝不把原文墙铺进轮次正文。
  if (looksLikeStructuredJson(text)) {
    const peeked = peekJsonStringField(text, 'summary')
    if (peeked !== undefined && peeked !== '') {
      return <StructuredEnvelopeResult envelope={{ summary: peeked }} compact />
    }
  }
  return (
    <div className="min-w-0 flex-1 overflow-x-auto text-muted [&_p]:my-1">
      <Markdown text={readableCardText(text)} codeWrap />
    </div>
  )
}

export function ReviewLoopCard({
  loop,
  onOpenDetail,
  onOpenRun,
}: {
  readonly loop: ReviewLoopView
  readonly onOpenDetail?: ((payload: StructuredPayload) => void) | undefined
  readonly onOpenRun?: ((runId: string) => void) | undefined
}) {
  const { t } = useTranslation('session')
  const lastRoundFeedback = loop.rounds.at(-1)?.feedback
  const showFooter =
    loop.summary !== undefined &&
    loop.summary !== '' &&
    !(lastRoundFeedback !== undefined && sameReadableCardText(loop.summary, lastRoundFeedback))
  return (
    <section
      aria-label={t('review.title')}
      className="rounded-card bg-raise p-3 shadow-1"
      data-review-id={loop.reviewId}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Repeat aria-hidden className="size-3.5 shrink-0 text-accent" />
        <span className="min-w-0 flex-1 font-medium text-fg2">{t('review.title')}</span>
        <span className="text-note text-muted">
          {t('review.rounds', { count: loop.rounds.length })}
        </span>
        <Badge tone={statusTone(loop.status)}>
          {loop.status === undefined ? t('review.running') : t(`review.status.${loop.status}`)}
        </Badge>
      </div>
      {loop.rounds.length > 0 && (
        <ol className="mt-2 flex flex-col gap-2">
          {loop.rounds.map((round) => (
            <li key={round.round} className="flex flex-col gap-1.5 text-note">
              <div className="flex flex-wrap items-center gap-2">
                <span className="shrink-0 text-faint">
                  {t('review.round', { round: round.round })}
                </span>
                <Badge tone={round.verdict === 'pass' ? 'ok' : 'warn'}>
                  {t(`review.verdict.${round.verdict}`)}
                </Badge>
                {onOpenRun !== undefined &&
                  (round.makerRunId !== '' || round.checkerRunId !== '') && (
                    <span className="ml-auto flex items-center gap-2 text-note text-faint">
                      {round.makerRunId !== '' && (
                        <button
                          type="button"
                          onClick={() => onOpenRun(round.makerRunId)}
                          className="hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          {t('review.openMaker')}
                        </button>
                      )}
                      {round.checkerRunId !== '' && (
                        <button
                          type="button"
                          onClick={() => onOpenRun(round.checkerRunId)}
                          className="hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          {t('review.openChecker')}
                        </button>
                      )}
                    </span>
                  )}
              </div>
              {round.feedback !== undefined && (
                <RoundBody text={round.feedback} onOpenDetail={onOpenDetail} />
              )}
            </li>
          ))}
        </ol>
      )}
      {showFooter && loop.summary !== undefined && (
        <div className="mt-2 overflow-x-auto text-note text-muted [&_p]:my-1">
          <Markdown text={readableCardText(loop.summary)} codeWrap />
        </div>
      )}
    </section>
  )
}

const statusTone = (status: ReviewLoopView['status']): BadgeTone => {
  if (status === 'passed') return 'ok'
  if (status === 'failed' || status === 'stopped') return 'danger'
  if (status === 'exhausted' || status === 'limit_reached') return 'warn'
  return 'sunk2'
}
