/** Vertical spacing for one turn tick inside a fixed-height navigation track. */
export function railPitch(turnCount: number, trackHeight: number, maxPitch = 12): number {
  if (turnCount <= 0 || trackHeight <= 0) return maxPitch
  return Math.min(maxPitch, trackHeight / turnCount)
}

/** Total content height of all ticks (may be less than track when pitch is capped). */
export function railContentHeight(turnCount: number, pitch: number): number {
  if (turnCount <= 0) return 0
  return turnCount * pitch
}

/** Y center of tick `index` within the track (pixels from top). */
export function railTickCenterY(index: number, pitch: number): number {
  return (index + 0.5) * pitch
}

/** Nearest turn index for a pointer position along the track. */
export function railIndexAtY(y: number, turnCount: number, pitch: number): number {
  if (turnCount <= 0 || pitch <= 0) return 0
  const index = Math.floor(y / pitch)
  return Math.max(0, Math.min(turnCount - 1, index))
}

/** Horizontal fisheye falloff: 1 at pointer, 0 at or beyond `radiusPx`. */
export function fisheyeIntensity(distancePx: number, radiusPx: number): number {
  if (radiusPx <= 0 || distancePx >= radiusPx) return 0
  const t = 1 - distancePx / radiusPx
  return t * t
}

export interface RailTickMetrics {
  readonly widthPx: number
  readonly bright: boolean
}

const TICK_BASE = 8
const TICK_FILES = 12
const TICK_CURRENT = 14
const TICK_HOVER = 16
const TICK_FISHEYE_MAX = 22

/** Pixel width and emphasis for one tick given fisheye and state. */
export function railTickMetrics(
  intensity: number,
  opts: {
    readonly shown: boolean
    readonly isCurrent: boolean
    readonly hasFiles: boolean
  },
): RailTickMetrics {
  const { shown, isCurrent, hasFiles } = opts
  let rest = TICK_BASE
  if (isCurrent) rest = TICK_CURRENT
  else if (hasFiles) rest = TICK_FILES

  const peaked = shown ? TICK_HOVER : rest
  const fisheyeWidth = rest + intensity * (TICK_FISHEYE_MAX - rest)
  const widthPx = Math.max(rest, peaked, fisheyeWidth)
  const bright = shown || intensity > 0.35 || isCurrent
  return { widthPx, bright }
}

/** Fisheye radius scales slightly with density so nearby ticks still taper visibly. */
export function fisheyeRadiusPx(pitch: number, turnCount: number): number {
  const byPitch = pitch * 8
  const byCount = turnCount > 30 ? 48 : 64
  return Math.max(28, Math.min(byCount, byPitch))
}
