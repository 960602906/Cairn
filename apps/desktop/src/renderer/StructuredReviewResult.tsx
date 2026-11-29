/**
 * 审查 / 委派结构化结果展示。
 *
 * 对话列只给简洁预览（判定、摘要、最多几条重点）；完整 findings / explore output
 * 放到右侧工作台，避免 JSON 墙或长列表淹没聊天区。
 */
import {
  coerceEnvelopeRecord,
  coerceMaybeJsonString,
  extractJsonValue,
  looksLikeStructuredJson,
  peekJsonStringField,
} from '@cairn/core'
import { PanelRight } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Markdown } from './Markdown.js'
import { cn } from './ui/index.js'

export { looksLikeStructuredJson, peekJsonStringField }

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
  if (typeof value !== 'string') return undefined
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  if (
    normalized === 'high' ||
    normalized === 'medium' ||
    normalized === 'low' ||
    normalized === 'info'
  ) {
    return normalized
  }
  if (
    normalized === '高' ||
    normalized === 'blocking' ||
    normalized === 'critical' ||
    normalized === 'error'
  ) {
    return 'high'
  }
  if (
    normalized === '中' ||
    normalized === 'important' ||
    normalized === 'warning' ||
    normalized === 'warn'
  ) {
    return 'medium'
  }
  if (
    normalized === '低' ||
    normalized === 'suggestion' ||
    normalized === 'suggestions' ||
    normalized === 'nit'
  ) {
    return 'low'
  }
  if (normalized === '提示' || normalized === '信息' || normalized === 'note') return 'info'
  return undefined
}

function verdictOf(value: unknown): 'pass' | 'revise' | undefined {
  if (value === 'pass' || value === 'revise') return value
  if (typeof value !== 'string') return undefined
  const normalized = value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_')
  if (
    normalized === 'pass' ||
    normalized === 'passed' ||
    normalized === 'approve' ||
    normalized === 'approved' ||
    normalized.startsWith('pass_')
  ) {
    return 'pass'
  }
  if (
    normalized === 'revise' ||
    normalized === 'fail' ||
    normalized === 'failed' ||
    normalized === 'needs_changes' ||
    normalized === 'needs_revision' ||
    normalized === 'reject' ||
    normalized === 'rejected' ||
    normalized === 'partially_satisfies' ||
    normalized === 'partial' ||
    normalized.startsWith('partial_')
  ) {
    return 'revise'
  }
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

function findingsOf(value: unknown, defaultSeverity?: ReviewFindingSeverity): ReviewFinding[] {
  if (Array.isArray(value)) {
    return value.flatMap((entry) => {
      const finding = findingOf(entry)
      if (!finding) return []
      if (finding.severity !== undefined || defaultSeverity === undefined) return [finding]
      return [{ ...finding, severity: defaultSeverity }]
    })
  }
  // 分组对象：{ blocking: [...], important: [...], suggestions: [...] }
  const record = asRecord(value)
  if (!record) return []
  return Object.entries(record).flatMap(([key, entries]) =>
    findingsOf(entries, severityOf(key) ?? defaultSeverity),
  )
}

function stringListOf(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.flatMap((entry) =>
    typeof entry === 'string' && entry.trim() !== '' ? [entry.trim()] : [],
  )
}

function reviewFromRecord(record: Record<string, unknown>): StructuredReview | undefined {
  const verdict = verdictOf(record['verdict'])
  const summary = stringField(record, 'feedback', 'summary')
  const findings = [
    ...findingsOf(record['findings']),
    ...findingsOf(record['issues']),
    ...findingsOf(record['gradedFindings']),
  ]
  const verifiedAccurate = [
    ...stringListOf(record['verified_accurate']),
    ...stringListOf(record['what_checks_out']),
    ...stringListOf(record['whatChecksOut']),
  ]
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
  const parsed = extractJsonValue(text)
  return parsed === undefined ? undefined : coerceEnvelopeRecord(parsed)
}

function envelopeFromRecord(record: Record<string, unknown>): StructuredEnvelope | undefined {
  const summary = stringField(record, 'summary')
  if (summary === undefined) return undefined
  // 纯 `{summary}` 留给 Markdown；带 status / output 的才当委派信封。
  // status 允许为 null（模型常写），只要键存在或另有 output 即可。
  if (!('status' in record) && !('output' in record)) return undefined
  const status = typeof record['status'] === 'string' ? record['status'] : undefined
  const rawOutput = record['output'] === null ? undefined : coerceMaybeJsonString(record['output'])
  const output = rawOutput === null ? undefined : rawOutput
  return {
    summary,
    ...(status === undefined ? {} : { status }),
    ...('output' in record && output !== undefined ? { output } : {}),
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
  // 委派信封：审查字段可能在 output 里（含字符串化 JSON）；外层 summary 可作回退摘要。
  const nested = asRecord(coerceMaybeJsonString(record['output']))
  const fromNested = nested ? reviewFromRecord(nested) : undefined
  if (fromNested) {
    const outerSummary = stringField(record, 'summary')
    // nested.feedback 是给 maker 的修改意见，优先保留；否则用外层 summary，避免与 output 内叙述叠两段。
    const nestedFeedback = nested ? stringField(nested, 'feedback') : undefined
    if (nestedFeedback !== undefined) {
      return { ...fromNested, summary: nestedFeedback }
    }
    if (outerSummary !== undefined) {
      const { conclusion, ...rest } = fromNested
      return {
        ...rest,
        summary: outerSummary,
        ...(conclusion !== undefined && conclusion !== outerSummary ? { conclusion } : {}),
      }
    }
    return fromNested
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

const OUTPUT_FIELD_KEYS = [
  'status',
  'summary',
  'output',
  'structure',
  'structureMap',
  'importGraph',
  'scope',
  'method',
  'verdict',
  'findings',
  'issues',
  'gradedFindings',
  'blocking',
  'important',
  'suggestions',
  'goal_satisfied',
  'residual_issues',
  'verified_accurate',
  'conclusion',
  'reviewedFiles',
  'files',
  'project_files',
  'risks',
  'testCoverageGaps',
  'coverageGaps',
  'groups',
  'severity',
  'items',
  'location',
  'gap',
  'impact',
  'minimalRecommendations',
  'noIssueNotes',
  'what_checks_out',
  'whatChecksOut',
  'problem',
  'impact',
  'fix',
  'notes',
  'snippets',
  'reads_only',
  'question',
] as const

/** 未命中词表时，把 camelCase / snake_case 拆成 Title Case，避免侧栏直接甩原始键名。 */
export function humanizeFieldKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (spaced === '') return key
  return spaced.replace(/\b[a-zA-Z]/g, (ch) => ch.toUpperCase())
}

function localizeOutputKey(translate: (key: string) => string, key: string): string {
  const i18nKey = `review.field.${key}`
  const label = translate(i18nKey)
  return label === i18nKey ? humanizeFieldKey(key) : label
}

function localizeOutputValue(
  translate: (key: string) => string,
  key: string,
  value: string,
): string {
  const valueKey = `review.value.${value}`
  const valueLabel = translate(valueKey)
  if (valueLabel !== valueKey) return valueLabel
  const lowerKey = `review.value.${value.trim().toLowerCase()}`
  if (lowerKey !== valueKey) {
    const lowerLabel = translate(lowerKey)
    if (lowerLabel !== lowerKey) return lowerLabel
  }
  if (key === 'severity' || key === 'Severity') {
    const mapped = severityOf(value)
    if (mapped) {
      const i18nKey = `review.severity.${mapped}`
      const label = translate(i18nKey)
      if (label !== i18nKey) return label
    }
  }
  if (key === 'verdict') {
    const mapped = verdictOf(value)
    if (mapped) {
      const i18nKey = `review.verdict.${mapped}`
      const label = translate(i18nKey)
      if (label !== i18nKey) return label
    }
  }
  return value
}

function OutputNode({
  value,
  fieldKey,
  depth = 0,
}: {
  readonly value: unknown
  readonly fieldKey?: string
  readonly depth?: number
}) {
  const { t } = useTranslation('session')
  const translate = (key: string) => t(key)
  if (Array.isArray(value) && value.length === 0) {
    return <span className="text-note text-muted">{t('review.detail.emptyList')}</span>
  }
  const emptyRecord = asRecord(value)
  if (emptyRecord && Object.keys(emptyRecord).length === 0) {
    return <span className="text-note text-muted">{t('review.detail.emptyObject')}</span>
  }
  if (!outputHasDetail(value)) return null
  if (typeof value === 'string') {
    // 字符串化的嵌套 JSON：还原后继续结构化渲染，避免侧栏/卡片再甩原文墙。
    const coerced = coerceMaybeJsonString(value)
    if (coerced !== value) {
      return (
        <OutputNode
          value={coerced}
          {...(fieldKey === undefined ? {} : { fieldKey })}
          depth={depth}
        />
      )
    }
    const display = fieldKey !== undefined ? localizeOutputValue(translate, fieldKey, value) : value
    const localizedShort =
      fieldKey !== undefined && display !== value && !display.includes('\n') && display.length <= 80
    if (localizedShort) {
      return <span className="text-note text-fg2">{display}</span>
    }
    return (
      <div className="overflow-x-auto text-note text-fg2 [&_p]:my-1">
        <Markdown text={display} codeWrap />
      </div>
    )
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return (
      <span className="text-note text-fg2">
        {localizeOutputValue(translate, fieldKey ?? '', String(value))}
      </span>
    )
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'string')) {
      return (
        <ul className="flex flex-col gap-1 text-note text-fg2">
          {value.map((item, index) => (
            <li key={`${item}:${index}`} className="rounded-item bg-sunk px-2.5 py-1.5">
              {localizeOutputValue(translate, fieldKey ?? '', item)}
            </li>
          ))}
        </ul>
      )
    }
    // 数组项若是 finding 形状，走 FindingList
    const asFindings = findingsOf(value)
    if (asFindings.length === value.length) {
      return <FindingList findings={asFindings} />
    }
    return (
      <ul className="flex flex-col gap-1.5">
        {value.map((item, index) => (
          <li key={index} className="rounded-item bg-sunk px-2.5 py-2">
            <OutputNode
              value={item}
              {...(fieldKey === undefined ? {} : { fieldKey })}
              depth={depth + 1}
            />
          </li>
        ))}
      </ul>
    )
  }
  const record = asRecord(value)
  if (record) {
    const entries = Object.entries(record)
    // 优先把常见字段排前面，其余按原顺序
    const rank = new Map(OUTPUT_FIELD_KEYS.map((key, index) => [key, index]))
    entries.sort(([a], [b]) => {
      const left = rank.get(a as (typeof OUTPUT_FIELD_KEYS)[number]) ?? 1000
      const right = rank.get(b as (typeof OUTPUT_FIELD_KEYS)[number]) ?? 1000
      return left - right
    })
    return (
      <dl className={cn('flex flex-col gap-2', depth === 0 && 'mt-2')}>
        {entries.map(([key, entry]) => (
          <div
            key={key}
            className={cn('rounded-item px-2.5 py-2', depth === 0 ? 'bg-sunk' : 'bg-sunk2')}
          >
            <dt className="text-[11px] font-medium text-muted">
              {localizeOutputKey(translate, key)}
            </dt>
            <dd className="mt-1 min-w-0">
              <OutputNode value={entry} fieldKey={key} depth={depth + 1} />
            </dd>
          </div>
        ))}
      </dl>
    )
  }
  return (
    <pre className="overflow-x-auto rounded-item bg-sunk px-2.5 py-2 text-[12px] text-fg2 whitespace-pre-wrap break-words">
      {typeof value === 'bigint'
        ? value.toString()
        : (JSON.stringify(value, null, 2) ?? String(value))}
      <span className="sr-only">{t('review.detail.rawOutput')}</span>
    </pre>
  )
}

function OutputPreview({ value }: { readonly value: unknown }) {
  if (!outputHasDetail(value)) return null
  return <OutputNode value={value} depth={0} />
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
      {compact && onOpenDetail !== undefined && reviewNeedsDetail(review) ? (
        <DetailTrigger onOpen={onOpenDetail} />
      ) : null}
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
      {compact && onOpenDetail !== undefined && envelopeNeedsDetail(envelope) ? (
        <DetailTrigger onOpen={onOpenDetail} />
      ) : null}
    </section>
  )
}

/** 把「打开侧栏」回调绑到具体载荷；无回调时返回 undefined，避免空按钮。 */
export function bindOpenDetail(
  onOpenDetail: ((payload: StructuredPayload) => void) | undefined,
  payload: StructuredPayload,
): (() => void) | undefined {
  if (onOpenDetail === undefined) return undefined
  return () => onOpenDetail(payload)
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
        onOpenDetail={bindOpenDetail(onOpenDetail, payload)}
      />
    )
  }
  return (
    <StructuredEnvelopeResult
      envelope={payload.envelope}
      compact
      onOpenDetail={bindOpenDetail(onOpenDetail, payload)}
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

/** 卡片内短摘要：信封/审查 JSON → 可读摘要；截断/残缺时窥探 summary；再否则原样返回。 */
export function readableCardText(text: string): string {
  return (
    extractReadableSummary(text) ??
    (looksLikeStructuredJson(text) ? peekJsonStringField(text, 'summary') : undefined) ??
    text
  )
}

/** 两段卡片正文是否实质相同（用于去掉 footer 与末轮/末阶段的重复）。 */
export function sameReadableCardText(a: string, b: string): boolean {
  const left = readableCardText(a).trim()
  const right = readableCardText(b).trim()
  return left !== '' && left === right
}

/**
 * 流式阶段：已能解析则走紧凑卡片；否则窥探 summary 或显示「生成结构化结果」占位，
 * 避免半截 JSON 刷屏。
 */
export function streamingStructuredSummary(text: string): string | undefined {
  return extractReadableSummary(text) ?? peekJsonStringField(text, 'summary')
}
