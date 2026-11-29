/**
 * 审查 / 委派结构化结果展示。
 *
 * 对话列只给简洁预览（判定、摘要、最多几条重点）；完整 findings / explore output
 * 放到右侧工作台，避免 JSON 墙或长列表淹没聊天区。
 */
import { PanelRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Markdown } from './Markdown.js'
import { cn } from './ui/index.js'

export type ReviewFindingSeverity = 'high' | 'medium' | 'low' | 'info'

export interface ReviewFinding {
  readonly severity?: ReviewFindingSeverity
  readonly file?: string
  readonly line?: number
  readonly message: string
}

export interface StructuredReview {
  readonly verdict?: 'pass' | 'revise'
  readonly summary?: string
  readonly findings: readonly ReviewFinding[]
  readonly verifiedAccurate?: readonly string[]
  readonly conclusion?: string
}

/** 委派信封 `{ status, summary, output }`（探索阶段等）。 */
export interface StructuredEnvelope {
  readonly status?: string
  readonly summary: string
  readonly output?: unknown
}

export type StructuredPayload =
  | { readonly kind: 'review'; readonly review: StructuredReview }
  | { readonly kind: 'envelope'; readonly envelope: StructuredEnvelope }

/** 对话列内联最多展示的 findings 条数；其余进侧栏。 */
export const INLINE_FINDING_LIMIT = 3

const SEVERITY_CLASS: Record<ReviewFindingSeverity, string> = {
  high: 'bg-danger-soft text-danger',
  medium: 'bg-warn-soft text-warn',
  low: 'bg-sunk2 text-muted',
  info: 'bg-accent-soft text-accent',
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined
}

function severityOf(value: unknown): ReviewFindingSeverity | undefined {
  if (value === 'high' || value === 'medium' || value === 'low' || value === 'info') return value
  if (value === '高') return 'high'
  if (value === '中') return 'medium'
  if (value === '低') return 'low'
  if (value === '提示' || value === '信息') return 'info'
  return undefined
}

function stringField(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = record[key]
    if (typeof value === 'string' && value.trim() !== '') return value.trim()
  }
  return undefined
}

function findingOf(value: unknown): ReviewFinding | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const message = stringField(record, 'message', 'problem', 'title', 'description', 'issue')
  if (message === undefined) return undefined
  const location = stringField(record, 'file', 'location', 'path')
  let file = location
  let line = typeof record['line'] === 'number' ? record['line'] : undefined
  if (file !== undefined && line === undefined) {
    const match = /^(.*?):(\d+)\s*$/.exec(file)
    if (match?.[1] && match[2]) {
      file = match[1]
      line = Number(match[2])
    }
  }
  const severity = severityOf(record['severity'])
  return {
    message,
    ...(severity === undefined ? {} : { severity }),
    ...(file === undefined ? {} : { file }),
    ...(line === undefined ? {} : { line }),
  }
}

function findingsOf(value: unknown): ReviewFinding[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) => {
    const finding = findingOf(entry)
    return finding ? [finding] : []
  })
}

function stringListOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) =>
    typeof entry === 'string' && entry.trim() !== '' ? [entry.trim()] : [],
  )
}

function reviewFromRecord(record: Record<string, unknown>): StructuredReview | undefined {
  const verdict =
    record['verdict'] === 'pass' || record['verdict'] === 'revise' ? record['verdict'] : undefined
  const summary = stringField(record, 'feedback', 'summary')
  const findings = [...findingsOf(record['findings']), ...findingsOf(record['issues'])]
  const verifiedAccurate = stringListOf(record['verified_accurate'])
  const conclusion = stringField(record, 'conclusion')
  // 必须有判定或问题列表，避免把普通委派信封 `{summary}` 误当成审查结果。
  if (verdict === undefined && findings.length === 0) return undefined
  return {
    ...(verdict === undefined ? {} : { verdict }),
    ...(summary === undefined ? {} : { summary }),
    findings,
    ...(verifiedAccurate.length === 0 ? {} : { verifiedAccurate }),
    ...(conclusion === undefined || conclusion === summary ? {} : { conclusion }),
  }
}

function tryParseJson(text: string): unknown | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidates = [
    ...(fenced?.[1] ? [fenced[1].trim()] : []),
    ...(trimmed[0] === '{' || trimmed[0] === '[' ? [trimmed] : []),
  ]
  for (const candidate of candidates) {
    if (candidate === '') continue
    try {
      return JSON.parse(candidate)
    } catch {
      // 截断或夹杂模型标签时尽量抢救：取第一个完整对象/数组片段。
      const start = candidate.search(/[{[]/)
      if (start < 0) continue
      const open = candidate[start]
      const close = open === '{' ? '}' : ']'
      let depth = 0
      for (let i = start; i < candidate.length; i += 1) {
        if (candidate[i] === open) depth += 1
        else if (candidate[i] === close) {
          depth -= 1
          if (depth === 0) {
            try {
              return JSON.parse(candidate.slice(start, i + 1))
            } catch {
              break
            }
          }
        }
      }
    }
  }
  return undefined
}

function envelopeFromRecord(record: Record<string, unknown>): StructuredEnvelope | undefined {
  const summary = stringField(record, 'summary')
  if (summary === undefined) return undefined
  const hasEnvelopeShape =
    'status' in record ||
    'output' in record ||
    ('summary' in record && Object.keys(record).length >= 1)
  // 纯 `{summary}` 且没有 status/output 时留给 Markdown；带 status/output 的才当信封。
  if (!('status' in record) && !('output' in record) && !hasEnvelopeShape) return undefined
  if (!('status' in record) && !('output' in record)) return undefined
  const status = typeof record['status'] === 'string' ? record['status'] : undefined
  return {
    summary,
    ...(status === undefined ? {} : { status }),
    ...('output' in record ? { output: record['output'] } : {}),
  }
}

/** 尝试把整段助手正文解析成审查结果；不是 JSON 或形状不对时返回 undefined。 */
export function parseStructuredReview(text: string): StructuredReview | undefined {
  const parsed = tryParseJson(text)
  if (parsed === undefined) return undefined
  if (Array.isArray(parsed)) {
    const findings = findingsOf(parsed)
    return findings.length > 0 ? { findings } : undefined
  }
  const record = asRecord(parsed)
  if (!record) return undefined
  // 委派信封：审查字段可能在 output 里；外层 summary 可作回退摘要。
  const nested = asRecord(record['output'])
  const fromNested = nested ? reviewFromRecord(nested) : undefined
  if (fromNested) {
    const outerSummary = stringField(record, 'summary')
    if (fromNested.summary !== undefined || outerSummary === undefined) return fromNested
    return { ...fromNested, summary: outerSummary }
  }
  const direct = reviewFromRecord(record)
  if (direct) return direct
  return undefined
}

/** 解析审查结果或委派信封；都不是时返回 undefined（调用方回退 Markdown）。 */
export function parseStructuredPayload(text: string): StructuredPayload | undefined {
  const review = parseStructuredReview(text)
  if (review) return { kind: 'review', review }
  const parsed = tryParseJson(text)
  const record = asRecord(parsed)
  if (!record) return undefined
  const envelope = envelopeFromRecord(record)
  if (envelope) return { kind: 'envelope', envelope }
  return undefined
}

/**
 * 从可能是 JSON 信封 / 审查结果的文本里抽出给人看的摘要。
 * 卡片正文用：有可读 summary 就返回它，否则返回 undefined（调用方再决定是否展示原文）。
 */
export function extractReadableSummary(text: string): string | undefined {
  const payload = parseStructuredPayload(text)
  if (payload?.kind === 'review') {
    return payload.review.summary ?? payload.review.conclusion
  }
  if (payload?.kind === 'envelope') return payload.envelope.summary
  return undefined
}

function outputHasDetail(output: unknown): boolean {
  if (output === undefined || output === null) return false
  if (typeof output === 'string') return output.trim() !== ''
  if (Array.isArray(output)) return output.length > 0
  if (typeof output === 'object') return Object.keys(output as object).length > 0
  return true
}

export function reviewNeedsDetail(
  review: StructuredReview,
  inlineLimit = INLINE_FINDING_LIMIT,
): boolean {
  return (
    review.findings.length > inlineLimit ||
    (review.verifiedAccurate?.length ?? 0) > 0 ||
    (review.conclusion !== undefined && review.conclusion !== review.summary)
  )
}

export function envelopeNeedsDetail(envelope: StructuredEnvelope): boolean {
  return outputHasDetail(envelope.output)
}

function FindingList({
  findings,
  limit,
}: {
  readonly findings: readonly ReviewFinding[]
  readonly limit?: number
}) {
  const { t } = useTranslation('session')
  const visible = limit === undefined ? findings : findings.slice(0, limit)
  if (visible.length === 0) return null
  return (
    <ul className="mt-2 flex flex-col gap-1.5">
      {visible.map((finding, index) => (
        <li
          key={`${finding.file ?? ''}:${finding.line ?? ''}:${finding.message}:${index}`}
          className="rounded-item bg-sunk px-2.5 py-2 text-note"
        >
          <div className="flex flex-wrap items-center gap-1.5">
            {finding.severity !== undefined && (
              <span
                className={cn(
                  'shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px]',
                  SEVERITY_CLASS[finding.severity],
                )}
              >
                {t(`review.severity.${finding.severity}`)}
              </span>
            )}
            {(finding.file !== undefined || finding.line !== undefined) && (
              <span className="font-mono text-[12px] text-muted">
                {[finding.file, finding.line === undefined ? undefined : `:${finding.line}`]
                  .filter((part): part is string => part !== undefined)
                  .join('')}
              </span>
            )}
          </div>
          <p className="mt-1 text-fg2">{finding.message}</p>
        </li>
      ))}
    </ul>
  )
}

function DetailTrigger({ onOpen }: { readonly onOpen: () => void }) {
  const { t } = useTranslation('session')
  return (
    <button
      type="button"
      onClick={onOpen}
      className="mt-2 inline-flex items-center gap-1.5 rounded-[6px] px-1.5 py-1 text-[12px] text-muted transition-colors hover:bg-hover hover:text-fg2 focus-visible:ring-1 focus-visible:ring-accent"
      data-testid="structured-detail-trigger"
    >
      <PanelRight aria-hidden className="size-3.5" />
      {t('review.detail.inSidePanel')}
    </button>
  )
}

function OutputPreview({ value }: { readonly value: unknown }) {
  const { t } = useTranslation('session')
  if (!outputHasDetail(value)) return null
  if (typeof value === 'string') {
    return (
      <div className="mt-2 overflow-x-auto text-note text-muted [&_p]:my-1">
        <Markdown text={value} codeWrap />
      </div>
    )
  }
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    return (
      <ul className="mt-2 flex flex-col gap-1 text-note text-fg2">
        {value.map((item, index) => (
          <li key={`${item}:${index}`} className="rounded-item bg-sunk px-2.5 py-1.5">
            {item}
          </li>
        ))}
      </ul>
    )
  }
  const record = asRecord(value)
  if (record) {
    const entries = Object.entries(record)
    return (
      <dl className="mt-2 flex flex-col gap-2">
        {entries.map(([key, entry]) => (
          <div key={key} className="rounded-item bg-sunk px-2.5 py-2">
            <dt className="font-mono text-[11px] text-muted">{key}</dt>
            <dd className="mt-1 text-note text-fg2 whitespace-pre-wrap break-words">
              {typeof entry === 'string' || typeof entry === 'number' || typeof entry === 'boolean'
                ? String(entry)
                : JSON.stringify(entry, null, 2)}
            </dd>
          </div>
        ))}
      </dl>
    )
  }
  return (
    <pre className="mt-2 overflow-x-auto rounded-item bg-sunk px-2.5 py-2 text-[12px] text-fg2 whitespace-pre-wrap break-words">
      {JSON.stringify(value, null, 2)}
      <span className="sr-only">{t('review.detail.rawOutput')}</span>
    </pre>
  )
}

export function StructuredReviewResult({
  review,
  compact = false,
  onOpenDetail,
}: {
  readonly review: StructuredReview
  readonly compact?: boolean
  readonly onOpenDetail?: (() => void) | undefined
}) {
  const { t } = useTranslation('session')
  const showDetail = compact && onOpenDetail !== undefined && reviewNeedsDetail(review)
  return (
    <section
      aria-label={t('review.result.label')}
      className="my-2 rounded-card bg-raise p-3 shadow-1"
      data-testid="structured-review-result"
      data-compact={compact ? 'true' : undefined}
    >
      <div className="flex flex-wrap items-center gap-2">
        {review.verdict !== undefined && (
          <span
            className={cn(
              'shrink-0 rounded-[5px] px-1.5 py-0.5 text-[11px]',
              review.verdict === 'pass' ? 'bg-ok-soft text-ok' : 'bg-warn-soft text-warn',
            )}
          >
            {t(`review.verdict.${review.verdict}`)}
          </span>
        )}
        {review.summary !== undefined && (
          <p className="min-w-0 flex-1 text-ui text-fg2">{review.summary}</p>
        )}
        {compact && review.findings.length > 0 && (
          <span className="shrink-0 text-[11px] text-muted">
            {t('review.findings.count', { count: review.findings.length })}
          </span>
        )}
      </div>
      <FindingList
        findings={review.findings}
        {...(compact ? { limit: INLINE_FINDING_LIMIT } : {})}
      />
      {!compact && review.verifiedAccurate !== undefined && review.verifiedAccurate.length > 0 && (
        <div className="mt-3">
          <p className="text-[11px] font-medium text-muted">{t('review.verifiedAccurate')}</p>
          <ul className="mt-1.5 flex flex-col gap-1 text-note text-fg2">
            {review.verifiedAccurate.map((item, index) => (
              <li key={`${item}:${index}`} className="rounded-item bg-sunk px-2.5 py-1.5">
                {item}
              </li>
            ))}
          </ul>
        </div>
      )}
      {!compact && review.conclusion !== undefined && review.conclusion !== review.summary && (
        <p className="mt-3 text-note text-fg2">{review.conclusion}</p>
      )}
      {showDetail && onOpenDetail !== undefined && <DetailTrigger onOpen={onOpenDetail} />}
    </section>
  )
}

export function StructuredEnvelopeResult({
  envelope,
  compact = false,
  onOpenDetail,
}: {
  readonly envelope: StructuredEnvelope
  readonly compact?: boolean
  readonly onOpenDetail?: (() => void) | undefined
}) {
  const { t } = useTranslation('session')
  const showDetail = compact && onOpenDetail !== undefined && envelopeNeedsDetail(envelope)
  return (
    <section
      aria-label={t('review.envelope.label')}
      className="my-2 rounded-card bg-raise p-3 shadow-1"
      data-testid="structured-envelope-result"
      data-compact={compact ? 'true' : undefined}
    >
      <div className="overflow-x-auto text-ui text-fg2 [&_p]:my-1">
        <Markdown text={envelope.summary} codeWrap />
      </div>
      {!compact && <OutputPreview value={envelope.output} />}
      {showDetail && onOpenDetail !== undefined && <DetailTrigger onOpen={onOpenDetail} />}
    </section>
  )
}

/** 对话列用：能解析就渲染紧凑结构化视图，否则返回 null。 */
export function StructuredPayloadInline({
  text,
  onOpenDetail,
}: {
  readonly text: string
  readonly onOpenDetail?: ((payload: StructuredPayload) => void) | undefined
}) {
  const payload = parseStructuredPayload(text)
  if (!payload) return null
  if (payload.kind === 'review') {
    return (
      <StructuredReviewResult
        review={payload.review}
        compact
        {...(onOpenDetail === undefined ? {} : { onOpenDetail: () => onOpenDetail(payload) })}
      />
    )
  }
  return (
    <StructuredEnvelopeResult
      envelope={payload.envelope}
      compact
      {...(onOpenDetail === undefined ? {} : { onOpenDetail: () => onOpenDetail(payload) })}
    />
  )
}

/** 侧栏用：完整结构化详情。 */
export function StructuredPayloadDetail({ payload }: { readonly payload: StructuredPayload }) {
  if (payload.kind === 'review') {
    return <StructuredReviewResult review={payload.review} />
  }
  return <StructuredEnvelopeResult envelope={payload.envelope} />
}

/** 卡片内短摘要：信封/审查 JSON → 可读摘要；解析失败则原样返回。 */
export function readableCardText(text: string): string {
  const summary = extractReadableSummary(text)
  if (summary !== undefined) return summary
  const payload = parseStructuredPayload(text)
  if (payload?.kind === 'review' && payload.review.verdict !== undefined) {
    return payload.review.summary ?? text
  }
  return text
}
