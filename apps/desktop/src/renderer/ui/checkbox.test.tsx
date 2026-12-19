// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Checkbox } from './checkbox.js'

afterEach(cleanup)

describe('Checkbox', () => {
  it('sets the native indeterminate state', () => {
    const { container, rerender } = render(<Checkbox indeterminate readOnly />)
    const input = container.querySelector('input')!
    expect(input.indeterminate).toBe(true)
    rerender(<Checkbox indeterminate={false} readOnly />)
    expect(input.indeterminate).toBe(false)
  })
})
