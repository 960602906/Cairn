// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  THINKING_INTENSITY_LEVELS,
  ThinkingIntensitySlider,
  thinkingIntensityFillPercent,
  thinkingIntensityStopIndex,
  thinkingIntensityTokenClasses,
} from './ThinkingIntensitySlider.js'

afterEach(() => cleanup())

describe('thinkingIntensityTokenClasses', () => {
  it('maps each level to semantic fill, soft, text, and ring tokens', () => {
    expect(thinkingIntensityTokenClasses('low')).toEqual({
      fill: 'bg-ok',
      soft: 'bg-ok-soft',
      text: 'text-ok',
      ring: 'ring-ok',
    })
    expect(thinkingIntensityTokenClasses('medium')).toEqual({
      fill: 'bg-warn',
      soft: 'bg-warn-soft',
      text: 'text-warn',
      ring: 'ring-warn',
    })
    expect(thinkingIntensityTokenClasses('high')).toEqual({
      fill: 'bg-accent',
      soft: 'bg-accent-soft',
      text: 'text-accent',
      ring: 'ring-accent',
    })
  })
})

describe('thinkingIntensity stops', () => {
  it('snaps to three discrete indices and fill widths', () => {
    for (const level of THINKING_INTENSITY_LEVELS) {
      expect(thinkingIntensityStopIndex(level)).toBe(
        THINKING_INTENSITY_LEVELS.indexOf(level) as 0 | 1 | 2,
      )
    }
    expect(thinkingIntensityFillPercent('low')).toBe(0)
    expect(thinkingIntensityFillPercent('medium')).toBe(50)
    expect(thinkingIntensityFillPercent('high')).toBe(100)
  })
})

describe('ThinkingIntensitySlider', () => {
  it('renders labels and level-colored value text', () => {
    render(
      <ThinkingIntensitySlider
        value="medium"
        onChange={() => {}}
        ariaLabel="思考强度"
        titleLabel="思考强度"
        valueLabel="中"
      />,
    )
    expect(screen.getByText('思考强度')).toBeTruthy()
    const value = screen.getByText('中')
    expect(value.className).toMatch(/text-warn/)
    const slider = screen.getByRole('slider', { name: '思考强度' })
    expect(slider.getAttribute('aria-valuenow')).toBe('1')
    expect(slider.getAttribute('aria-valuetext')).toBe('中')
    expect(slider.className).toMatch(/bg-warn-soft/)
    const fill = slider.firstElementChild as HTMLElement
    expect(fill.style.width).toBe('50%')
    expect(fill.className).toMatch(/bg-warn/)
    const thumb = slider.children[1] as HTMLElement
    expect(thumb.className).toMatch(/bg-switch-thumb/)
    expect(thumb.className).toMatch(/ring-warn/)
  })

  it('snaps pointer clicks to low, medium, and high', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <ThinkingIntensitySlider
        value="high"
        onChange={onChange}
        ariaLabel="思考强度"
        titleLabel="思考强度"
        valueLabel="高"
      />,
    )
    const slider = screen.getByRole('slider', { name: '思考强度' })
    vi.spyOn(slider, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      width: 300,
      height: 18,
      top: 0,
      left: 0,
      right: 300,
      bottom: 18,
      toJSON: () => ({}),
    } as DOMRect)

    fireEvent.pointerDown(slider, { clientX: 20, pointerId: 1 })
    expect(onChange).toHaveBeenCalledWith('low')

    onChange.mockClear()
    fireEvent.pointerDown(slider, { clientX: 150, pointerId: 2 })
    expect(onChange).toHaveBeenCalledWith('medium')

    onChange.mockClear()
    rerender(
      <ThinkingIntensitySlider
        value="medium"
        onChange={onChange}
        ariaLabel="思考强度"
        titleLabel="思考强度"
        valueLabel="中"
      />,
    )
    fireEvent.pointerDown(slider, { clientX: 280, pointerId: 3 })
    expect(onChange).toHaveBeenCalledWith('high')
  })

  it('steps with arrow keys', () => {
    const onChange = vi.fn()
    render(
      <ThinkingIntensitySlider
        value="medium"
        onChange={onChange}
        ariaLabel="思考强度"
        titleLabel="思考强度"
        valueLabel="中"
      />,
    )
    const slider = screen.getByRole('slider', { name: '思考强度' })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(onChange).toHaveBeenCalledWith('low')
    onChange.mockClear()
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(onChange).toHaveBeenCalledWith('high')
  })
})
