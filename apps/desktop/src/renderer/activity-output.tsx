/**
 * 活动页后台命令的输出区：按终端令牌解析 ANSI 着色，默认收起、展开后限高滚动。
 */
import type { CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { parseAnsi, type AnsiColor, type AnsiSegment } from '@cairn/core'
import type { BackgroundCommandOutput } from '@cairn/protocol'

const colorOf = (color: AnsiColor) => (typeof color === 'number' ? `var(--term-c${color})` : color)

function segmentStyle(segment: AnsiSegment): CSSProperties {
  const { style } = segment
  let fg =
    style.fg !== undefined ? colorOf(style.fg) : segment.stderr ? 'var(--term-err)' : undefined
  let bg = style.bg !== undefined ? colorOf(style.bg) : undefined
  if (style.inverse) [fg, bg] = [bg ?? 'var(--term-bg)', fg ?? 'var(--term-fg)']
  const decoration = [style.underline && 'underline', style.strike && 'line-through'].filter(
    Boolean,
  )
  return {
    ...(fg ? { color: fg } : {}),
    ...(bg ? { background: bg } : {}),
    ...(style.bold ? { fontWeight: 600 } : {}),
    ...(style.dim ? { opacity: 0.6 } : {}),
    ...(style.italic ? { fontStyle: 'italic' } : {}),
    ...(decoration.length > 0 ? { textDecoration: decoration.join(' ') } : {}),
  }
}

export function CommandOutput({
  output,
}: {
  readonly output: BackgroundCommandOutput | undefined
}) {
  const { t } = useTranslation('session')
  const lines = output === undefined ? undefined : parseAnsi(output.chunks)
  return (
    <pre className="mr-4 mb-3 ml-[38px] max-h-52 overflow-auto rounded-item bg-term-bg px-3 py-2 font-mono text-term text-term-fg">
      {output === undefined ? (
        <span className="text-term-dim">{t('activity.outputLoading')}</span>
      ) : lines === undefined || lines.length === 0 ? (
        <span className="text-term-dim">{t('activity.outputEmpty')}</span>
      ) : (
        lines.map((line, index) => (
          <div key={index} className="whitespace-pre">
            {line.map((segment, segmentIndex) =>
              Object.keys(segment.style).length === 0 && !segment.stderr ? (
                segment.text
              ) : (
                <span key={segmentIndex} style={segmentStyle(segment)}>
                  {segment.text}
                </span>
              ),
            )}
          </div>
        ))
      )}
      {output !== undefined && output.omittedChars > 0 && (
        <span className="text-term-dim">
          {'\n'}
          {t('activity.outputOmitted', { chars: output.omittedChars })}
        </span>
      )}
    </pre>
  )
}
