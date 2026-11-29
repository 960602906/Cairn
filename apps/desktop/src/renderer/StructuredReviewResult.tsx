/**
 * 审查结果的结构化展示：当助手正文是审查 / 判定 JSON（verdict、findings / issues）时，
 * 用徽章与列表代替原始 JSON 墙；解析失败时返回 null，由调用方回退到 Markdown。
 */
import { useTranslation } from 'react-i18next'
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
}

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
  return value === 'high' || value === 'medium' || value === 'low' || value === 'info'
    ? value
    : undefined
}

function findingOf(value: unknown): ReviewFinding | undefined {
  const record = asRecord(value)
  if (!record) return undefined
  const message =
    typeof record['message'] === 'string'
      ? record['message']
      : typeof record['title'] === 'string'
        ? record['title']
        : typeof record['description'] === 'string'
          ? record['description']
          : undefined
  if (message === undefined || message.trim() === '') return undefined
  const file = typeof record['file'] === 'string' ? record['file'] : undefined
  const line = typeof record['line'] === 'number' ? record['line'] : undefined
  const severity = severityOf(record['severity'])
  return {
    message: message.trim(),
    ...(severity === undefined ? {} : { severity }),
    ...(file === undefined || file.trim() === '' ? {} : { file: file.trim() }),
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

function reviewFromRecord(record: Record<string, unknown>): StructuredReview | undefined {
  const verdict =
    record['verdict'] === 'pass' || record['verdict'] === 'revise' ? record['verdict'] : undefined
  const summary =
    typeof record['feedback'] === 'string'
      ? record['feedback']
      : typeof record['summary'] === 'string'
        ? record['summary']
        : undefined
  const findings = [...findingsOf(record['findings']), ...findingsOf(record['issues'])]
  // 必须有判定或问题列表，避免把普通委派信封 `{summary}` 误当成审查结果。
  if (verdict === undefined && findings.length === 0) return undefined
  return {
    ...(verdict === undefined ? {} : { verdict }),
    ...(summary === undefined || summary.trim() === '' ? {} : { summary: summary.trim() }),
    findings,
  }
}

/** 尝试把整段助手正文解析成审查结果；不是 JSON 或形状不对时返回 undefined。 */
export function parseStructuredReview(text: string): StructuredReview | undefined {
  const trimmed = text.trim()
  if (trimmed === '') return undefined
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed)
  const candidates = [
    ...(fenced?.[1] ? [fenced[1].trim()] : []),
    ...(trimmed[0] === '{' || trimmed[0] === '[' ? [trimmed] : []),
  ]
  for (const candidate of candidates) {
    if (candidate === '') continue
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    const record = asRecord(parsed)
    if (!record) continue
    // 委派信封：审查字段可能在 output 里。
    const nested = asRecord(record['output'])
    const fromNested = nested ? reviewFromRecord(nested) : undefined
    if (fromNested) return fromNested
    const direct = reviewFromRecord(record)
    if (direct) return direct
  }
  return undefined
}

export function StructuredReviewResult({ review }: { readonly review: StructuredReview }) {
  const { t } = useTranslation('session')
  return (
    <section
      aria-label={t('review.result.label')}
      className="my-2 rounded-card bg-raise p-3 shadow-1"
      data-testid="structured-review-result"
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
      </div>
      {review.findings.length > 0 && (
        <ul className="mt-2 flex flex-col gap-1.5">
          {review.findings.map((finding, index) => (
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
      )}
    </section>
  )
}
