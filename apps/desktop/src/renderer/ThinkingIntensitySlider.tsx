import type { ReasoningEffort } from '@cairn/protocol'
import { useCallback, type KeyboardEvent, type PointerEvent } from 'react'
import { cn } from './ui/index.js'

/** 思考强度三档；与协议 `ReasoningEffort` 一致。 */
export const THINKING_INTENSITY_LEVELS: readonly ReasoningEffort[] = ['low', 'medium', 'high']

const TRACK_H = 18

export function thinkingIntensityStopIndex(level: ReasoningEffort): 0 | 1 | 2 {
  const index = THINKING_INTENSITY_LEVELS.indexOf(level)
  if (index <= 0) return 0
  if (index === 1) return 1
  return 2
}

/** 滑轨左侧实色填充占比（%）：低 0、中 50、高 100。 */
export function thinkingIntensityFillPercent(level: ReasoningEffort): 0 | 50 | 100 {
  const index = thinkingIntensityStopIndex(level)
  return index === 0 ? 0 : index === 1 ? 50 : 100
}

export function thinkingIntensityTokenClasses(level: ReasoningEffort): {
  readonly fill: string
  readonly soft: string
  readonly text: string
  readonly ring: string
} {
  switch (level) {
    case 'low':
      return {
        fill: 'bg-ok',
        soft: 'bg-ok-soft',
        text: 'text-ok',
        ring: 'ring-ok',
      }
    case 'medium':
      return {
        fill: 'bg-warn',
        soft: 'bg-warn-soft',
        text: 'text-warn',
        ring: 'ring-warn',
      }
    default:
      return {
        fill: 'bg-accent',
        soft: 'bg-accent-soft',
        text: 'text-accent',
        ring: 'ring-accent',
      }
  }
}

function levelFromFraction(fraction: number): ReasoningEffort {
  if (fraction < 1 / 3) return 'low'
  if (fraction < 2 / 3) return 'medium'
  return 'high'
}

function thumbOffsetPercent(index: 0 | 1 | 2): number {
  return index === 0 ? 0 : index === 1 ? 50 : 100
}

export function ThinkingIntensitySlider({
  value,
  onChange,
  ariaLabel,
  titleLabel,
  valueLabel,
}: {
  readonly value: ReasoningEffort
  readonly onChange: (level: ReasoningEffort) => void
  readonly ariaLabel: string
  readonly titleLabel: string
  readonly valueLabel: string
}) {
  const index = thinkingIntensityStopIndex(value)
  const tokens = thinkingIntensityTokenClasses(value)
  const fill = thinkingIntensityFillPercent(value)
  const thumbLeft = thumbOffsetPercent(index)

  const pickFromTrack = useCallback(
    (clientX: number, currentTarget: HTMLElement) => {
      const rect = currentTarget.getBoundingClientRect()
      const fraction = rect.width > 0 ? (clientX - rect.left) / rect.width : 0
      const next = levelFromFraction(Math.min(1, Math.max(0, fraction)))
      if (next !== value) onChange(next)
    },
    [onChange, value],
  )

  const onTrackPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.preventDefault()
    event.currentTarget.setPointerCapture?.(event.pointerId)
    pickFromTrack(event.clientX, event.currentTarget)
  }

  const onTrackPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId) === false) return
    pickFromTrack(event.clientX, event.currentTarget)
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      const step = event.key === 'ArrowRight' ? 1 : -1
      const next =
        THINKING_INTENSITY_LEVELS[
          Math.min(THINKING_INTENSITY_LEVELS.length - 1, Math.max(0, index + step))
        ]!
      if (next !== value) onChange(next)
    }
  }

  return (
    <div className="px-1.5 pb-0.5">
      <div className="flex items-center justify-between gap-2 px-0.5 pb-1">
        <span className="text-[11px] font-medium text-faint">{titleLabel}</span>
        <span className={cn('text-[11px] font-medium', tokens.text)}>{valueLabel}</span>
      </div>
      <div
        role="slider"
        tabIndex={0}
        aria-label={ariaLabel}
        aria-valuemin={0}
        aria-valuemax={2}
        aria-valuenow={index}
        aria-valuetext={valueLabel}
        onKeyDown={onKeyDown}
        onPointerDown={onTrackPointerDown}
        onPointerMove={onTrackPointerMove}
        className={cn(
          'relative cursor-default rounded-full outline-none focus-visible:ring-1 focus-visible:ring-accent',
          tokens.soft,
        )}
        style={{ height: TRACK_H }}
      >
        <div
          aria-hidden
          className={cn('absolute inset-y-0 left-0 rounded-full', tokens.fill)}
          style={{ width: `${fill}%` }}
        />
        <div
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-1/2 size-[18px] rounded-full bg-switch-thumb ring-[1.5px]',
            tokens.ring,
          )}
          style={{
            left: `${thumbLeft}%`,
            transform: `translate(${thumbLeft === 100 ? '-100%' : thumbLeft === 50 ? '-50%' : '0'}, -50%)`,
          }}
        />
      </div>
    </div>
  )
}
