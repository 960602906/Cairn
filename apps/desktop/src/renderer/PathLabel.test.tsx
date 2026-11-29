// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { PathLabel } from './PathLabel.js'

afterEach(cleanup)

describe('PathLabel', () => {
  it('保留文件名、把目录放在可截断区域', () => {
    const { container } = render(<PathLabel path="test/math.test.ts" />)
    expect(container.textContent).toBe('test/math.test.ts')
    expect(screen.getByTitle('test/math.test.ts')).toBeDefined()
    const name = container.querySelector('.shrink-0')
    expect(name?.textContent).toBe('math.test.ts')
    const dir = container.querySelector('.truncate')
    expect(dir?.textContent).toBe('test/')
  })

  it('没有目录时只显示文件名', () => {
    const { container } = render(<PathLabel path="README.md" />)
    expect(container.querySelector('.truncate')).toBeNull()
    expect(container.textContent).toBe('README.md')
  })
})
