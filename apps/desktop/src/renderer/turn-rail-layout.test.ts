import { describe, expect, it } from 'vitest'
import {
  fisheyeIntensity,
  fisheyeRadiusPx,
  railContentHeight,
  railIndexAtY,
  railPitch,
  railTickCenterY,
  railTickMetrics,
} from './turn-rail-layout.js'

describe('turn rail layout', () => {
  it('caps pitch for short threads and shrinks for long ones', () => {
    expect(railPitch(4, 400)).toBe(12)
    expect(railPitch(40, 400)).toBe(10)
    expect(railPitch(100, 400)).toBe(4)
    expect(railPitch(0, 400)).toBe(12)
    expect(railPitch(10, 0)).toBe(12)
  })

  it('computes content height and tick centers', () => {
    const pitch = 8
    expect(railContentHeight(5, pitch)).toBe(40)
    expect(railTickCenterY(0, pitch)).toBe(4)
    expect(railTickCenterY(2, pitch)).toBe(20)
  })

  it('maps pointer y to the turn under the cursor', () => {
    expect(railIndexAtY(0, 10, 6)).toBe(0)
    expect(railIndexAtY(5.9, 10, 6)).toBe(0)
    expect(railIndexAtY(6, 10, 6)).toBe(1)
    expect(railIndexAtY(59, 10, 6)).toBe(9)
    expect(railIndexAtY(999, 10, 6)).toBe(9)
    expect(railIndexAtY(10, 0, 6)).toBe(0)
  })

  it('applies a smooth fisheye falloff', () => {
    expect(fisheyeIntensity(10, 10)).toBe(0)
    expect(fisheyeIntensity(20, 10)).toBe(0)
    expect(fisheyeIntensity(0, 40)).toBe(1)
    expect(fisheyeIntensity(20, 40)).toBe(0.25)
    expect(fisheyeIntensity(5, 0)).toBe(0)
  })

  it('widens ticks toward the pointer and marks them bright', () => {
    const atRest = railTickMetrics(0, { shown: false, isCurrent: false, hasFiles: false })
    expect(atRest.widthPx).toBe(8)
    expect(atRest.bright).toBe(false)

    const peaked = railTickMetrics(1, { shown: true, isCurrent: false, hasFiles: false })
    expect(peaked.widthPx).toBeGreaterThanOrEqual(16)
    expect(peaked.bright).toBe(true)

    const current = railTickMetrics(0, { shown: false, isCurrent: true, hasFiles: false })
    expect(current.widthPx).toBe(14)
    expect(current.bright).toBe(true)

    const fisheye = railTickMetrics(0.8, { shown: false, isCurrent: false, hasFiles: true })
    expect(fisheye.widthPx).toBeGreaterThan(12)
    expect(fisheye.bright).toBe(true)
  })

  it('scales fisheye radius with pitch and long threads', () => {
    expect(fisheyeRadiusPx(4, 10)).toBe(32)
    expect(fisheyeRadiusPx(12, 10)).toBe(64)
    expect(fisheyeRadiusPx(3, 80)).toBe(28)
  })

  it('covers empty layouts and fisheye radius bounds', () => {
    expect(railContentHeight(0, 8)).toBe(0)
    expect(railIndexAtY(12, 8, 0)).toBe(0)
    expect(fisheyeRadiusPx(10, 40)).toBe(48)
    expect(fisheyeRadiusPx(20, 10)).toBe(64)
    expect(fisheyeRadiusPx(2, 10)).toBe(28)
    expect(railTickMetrics(0.34, { shown: false, isCurrent: false, hasFiles: false }).bright).toBe(
      false,
    )
    expect(railTickMetrics(0.36, { shown: false, isCurrent: false, hasFiles: false }).bright).toBe(
      true,
    )
    expect(
      railTickMetrics(0, { shown: true, isCurrent: true, hasFiles: true }).widthPx,
    ).toBeGreaterThanOrEqual(16)
    expect(railTickMetrics(1, { shown: false, isCurrent: true, hasFiles: true }).widthPx).toBe(22)
  })

  it('fits fifty turns inside a typical viewport track', () => {
    const track = 520
    const turns = 50
    const pitch = railPitch(turns, track)
    expect(railContentHeight(turns, pitch)).toBeLessThanOrEqual(track)
    expect(pitch).toBeLessThanOrEqual(12)
    expect(pitch * 3).toBeGreaterThanOrEqual(2)
  })
})
