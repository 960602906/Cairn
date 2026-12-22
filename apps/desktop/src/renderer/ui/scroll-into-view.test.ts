// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { scrollIntoViewIfNeeded, scrollIntoViewInContainer } from './scroll-into-view.js'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

describe('scrollIntoViewInContainer', () => {
  it('only scrolls the nearest vertical scroll container and centers the target', () => {
    const outer = document.createElement('div')
    outer.style.overflowY = 'hidden'
    const container = document.createElement('div')
    container.style.overflowY = 'auto'
    const target = document.createElement('div')
    container.append(target)
    outer.append(container)
    document.body.append(outer)
    container.scrollTop = 100
    const scrollTo = vi.fn()
    container.scrollTo = scrollTo
    const outerScrollTo = vi.fn()
    outer.scrollTo = outerScrollTo
    Object.defineProperty(container, 'clientHeight', { value: 200, configurable: true })
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({ top: 0 } as DOMRect)
    vi.spyOn(target, 'getBoundingClientRect').mockReturnValue({ top: 300, height: 20 } as DOMRect)
    const intoView = vi.fn()
    Element.prototype.scrollIntoView = intoView

    scrollIntoViewInContainer(target)

    // 100 + 300 - 0 - (200 - 20) / 2 = 310
    expect(scrollTo).toHaveBeenCalledWith({ top: 310, behavior: 'auto' })
    expect(outerScrollTo).not.toHaveBeenCalled()
    expect(intoView).not.toHaveBeenCalled()
  })

  it('supports smooth scrolling, overflow: scroll, zero clamping and missing containers', () => {
    const container = document.createElement('div')
    container.style.overflowY = 'scroll'
    const target = document.createElement('div')
    container.append(target)
    document.body.append(container)
    const scrollTo = vi.fn()
    container.scrollTo = scrollTo

    scrollIntoViewInContainer(target, 'smooth')
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' })
    scrollIntoViewInContainer(null)
    scrollIntoViewInContainer(document.createElement('div'))
    const unscrollable = document.createElement('div')
    unscrollable.style.overflowY = 'auto'
    const child = document.createElement('div')
    unscrollable.append(child)
    scrollIntoViewInContainer(child)
    expect(scrollTo).toHaveBeenCalledTimes(1)
  })

  it('keeps scrollIntoViewIfNeeded working for list items without a scroll container', () => {
    const node = document.createElement('div')
    const scrollIntoView = vi.fn()
    node.scrollIntoView = scrollIntoView
    scrollIntoViewIfNeeded(node)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' })
    scrollIntoViewIfNeeded(null)
  })
})
