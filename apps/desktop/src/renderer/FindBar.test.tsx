// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useCallback, useRef, useState } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createI18n } from '@cairn/i18n'
import { FindBar } from './FindBar.js'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from './ui/collapsible.js'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

function Harness({
  open,
  text = '看看 cairn 和 Cairn',
  revision = 0,
  focusToken = 0,
  onClose = () => {},
}: {
  readonly open: boolean
  readonly text?: string
  readonly revision?: number
  readonly focusToken?: number
  readonly onClose?: () => void
}) {
  const root = useRef<HTMLDivElement>(null)
  return (
    <>
      <div data-testid="scroller" style={{ overflowY: 'auto' }}>
        <div data-testid="root" ref={root}>
          {text}
        </div>
      </div>
      <FindBar
        open={open}
        root={root}
        revision={revision}
        focusToken={focusToken}
        onClose={onClose}
      />
    </>
  )
}

const renderBar = (props: Parameters<typeof Harness>[0]) =>
  render(
    <I18nextProvider i18n={createI18n('zh-CN')}>
      <Harness {...props} />
    </I18nextProvider>,
  )

describe('FindBar', () => {
  it('counts matches and steps through them with the keyboard and buttons', async () => {
    const user = userEvent.setup()
    renderBar({ open: true })
    const input = screen.getByLabelText('在对话中查找')
    expect(document.activeElement).toBe(input)

    await user.type(input, 'cairn')
    await waitFor(() => expect(screen.getByText('1/2')).toBeTruthy())

    // 输入法组字时的 Enter 属于候选词确认，不跳到下一处。
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(screen.getByText('1/2')).toBeTruthy()

    await user.keyboard('{Enter}')
    expect(screen.getByText('2/2')).toBeTruthy()
    await user.keyboard('{Enter}')
    expect(screen.getByText('1/2')).toBeTruthy()
    await user.keyboard('{Shift>}{Enter}{/Shift}')
    expect(screen.getByText('2/2')).toBeTruthy()

    await user.click(screen.getByRole('button', { name: '下一处' }))
    expect(screen.getByText('1/2')).toBeTruthy()
    await user.click(screen.getByRole('button', { name: '上一处' }))
    expect(screen.getByText('2/2')).toBeTruthy()
  })

  it('shows no results and disables stepping when nothing matches', async () => {
    const user = userEvent.setup()
    renderBar({ open: true })
    const input = screen.getByLabelText('在对话中查找')
    await user.type(input, '没有')
    expect(screen.getByText('无结果')).toBeTruthy()
    expect((screen.getByRole('button', { name: '上一处' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    expect((screen.getByRole('button', { name: '下一处' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
    // 没有命中时按 Enter 不改变状态。
    await user.keyboard('{Enter}')
    expect(screen.getByText('无结果')).toBeTruthy()
  })

  it('shows no results for a data index without matches', async () => {
    const root = { current: null }
    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <FindBar
          open
          root={root}
          revision={0}
          focusToken={0}
          turns={[{ turnId: 't1', text: 'cairn', lower: 'cairn' }]}
          onRevealTurn={() => {}}
          onClose={() => {}}
        />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'missing')
    await waitFor(() => expect(screen.getByText('无结果')).toBeTruthy())
    expect((screen.getByRole('button', { name: '下一处' }) as HTMLButtonElement).disabled).toBe(
      true,
    )
  })

  it('keeps the data count when the search root is not mounted yet', async () => {
    const root = { current: null }
    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <FindBar
          open
          root={root}
          revision={0}
          focusToken={0}
          turns={[{ turnId: 't1', text: 'cairn', lower: 'cairn' }]}
          onRevealTurn={() => {}}
          onClose={() => {}}
        />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(screen.getByText('1/1')).toBeTruthy())
  })

  it('closes with Escape, the close button, or keeps focus with a new focus token', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const { rerender } = renderBar({ open: true, onClose })
    const input = screen.getByLabelText('在对话中查找')
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)

    onClose.mockClear()
    await user.click(screen.getByRole('button', { name: '关闭查找' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    input.blur()
    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Harness open focusToken={2} onClose={onClose} />
      </I18nextProvider>,
    )
    expect(document.activeElement).toBe(screen.getByLabelText('在对话中查找'))
  })

  it('expands a collapsed group when the match is inside it', async () => {
    const user = userEvent.setup()
    function Collapsed() {
      const root = useRef<HTMLDivElement>(null)
      return (
        <>
          <div ref={root}>
            <Collapsible defaultOpen={false}>
              <CollapsibleTrigger>展开活动</CollapsibleTrigger>
              <CollapsibleContent forceMount>隐藏的 cairn</CollapsibleContent>
            </Collapsible>
          </div>
          <FindBar open root={root} revision={0} focusToken={0} onClose={() => {}} />
        </>
      )
    }
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Collapsed />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    const trigger = screen.getByRole('button', { name: '展开活动' })
    await waitFor(() => expect(trigger.getAttribute('data-state')).toBe('open'))
  })

  it('highlights matches and scrolls the active one into view', async () => {
    const set = vi.fn()
    const remove = vi.fn()
    vi.stubGlobal('Highlight', class {})
    vi.stubGlobal('CSS', { highlights: { set, delete: remove } })
    const scrollIntoView = vi.fn()
    Element.prototype.scrollIntoView = scrollIntoView

    const user = userEvent.setup()
    const { rerender } = renderBar({ open: true })
    const scroller = screen.getByTestId('scroller')
    const scrollTo = vi.fn()
    scroller.scrollTo = scrollTo
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(set).toHaveBeenCalledWith('cairn-find', expect.anything()))
    await waitFor(() => expect(set).toHaveBeenCalledWith('cairn-find-active', expect.anything()))
    await waitFor(() => expect(scrollTo).toHaveBeenCalled())
    expect(scrollTo.mock.contexts[0]).toBe(scroller)
    expect(scrollIntoView).not.toHaveBeenCalled()

    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Harness open={false} />
      </I18nextProvider>,
    )
    expect(remove).toHaveBeenCalledWith('cairn-find')
    expect(remove).toHaveBeenCalledWith('cairn-find-active')
  })

  it('stops at a collapsed group without a trigger', async () => {
    const user = userEvent.setup()
    function Collapsed() {
      const root = useRef<HTMLDivElement>(null)
      return (
        <>
          <div ref={root}>
            <div data-collapsible-content="" data-state="closed">
              隐藏的 cairn
            </div>
          </div>
          <FindBar open root={root} revision={0} focusToken={0} onClose={() => {}} />
        </>
      )
    }
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Collapsed />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(screen.getByText('1/1')).toBeTruthy())
  })

  it('counts matches in unrendered turns and reveals the turn before highlighting', async () => {
    const set = vi.fn()
    vi.stubGlobal('Highlight', class {})
    vi.stubGlobal('CSS', { highlights: { set, delete: vi.fn() } })
    Element.prototype.scrollIntoView = vi.fn()
    const onRevealTurn = vi.fn()
    const turns = [
      { turnId: 't1', text: 'cairn visible', lower: 'cairn visible' },
      { turnId: 't2', text: 'hidden cairn', lower: 'hidden cairn' },
    ]

    function DataHarness() {
      const root = useRef<HTMLDivElement>(null)
      const [revealed, setRevealed] = useState(false)
      const reveal = useCallback((turnId: string) => {
        onRevealTurn(turnId)
        if (turnId === 't2') setRevealed(true)
      }, [])
      return (
        <>
          <div ref={root} data-testid="root">
            <div data-stream-turn="t1">cairn visible</div>
            {revealed && <div data-stream-turn="t2">hidden cairn</div>}
          </div>
          <FindBar
            open
            root={root}
            revision={0}
            focusToken={0}
            turns={turns}
            onRevealTurn={reveal}
            onClose={() => {}}
          />
        </>
      )
    }

    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <DataHarness />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    // 第一处命中在已渲染的轮次里。
    await waitFor(() => expect(screen.getByText('1/2')).toBeTruthy())
    expect(onRevealTurn).not.toHaveBeenCalled()

    // 第二处在未渲染的轮次：先请求滚到该轮，渲染出来后再高亮。
    await user.keyboard('{Enter}')
    await waitFor(() => expect(onRevealTurn).toHaveBeenCalledWith('t2'))
    expect(screen.getByText('2/2')).toBeTruthy()
    await waitFor(() => expect(set).toHaveBeenCalledWith('cairn-find-active', expect.anything()), {
      timeout: 10_000,
    })
  })

  it('requests the whole turn when only part of it is rendered', async () => {
    const set = vi.fn()
    vi.stubGlobal('Highlight', class {})
    vi.stubGlobal('CSS', { highlights: { set, delete: vi.fn() } })
    Element.prototype.scrollIntoView = vi.fn()
    const onRevealTurn = vi.fn()

    function PartialHarness() {
      const root = useRef<HTMLDivElement>(null)
      const [whole, setWhole] = useState(false)
      const reveal = useCallback((turnId: string) => {
        onRevealTurn(turnId)
        setWhole(true)
      }, [])
      return (
        <>
          <div ref={root}>
            {whole && <div data-stream-turn="t1">first cairn</div>}
            <div data-stream-turn="t1" {...(whole ? {} : { 'data-turn-partial': '' })}>
              second cairn
            </div>
          </div>
          <FindBar
            open
            root={root}
            revision={0}
            focusToken={0}
            turns={[{ turnId: 't1', text: 'first cairn second cairn', lower: undefined }]}
            onRevealTurn={reveal}
            onClose={() => {}}
          />
        </>
      )
    }

    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <PartialHarness />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(onRevealTurn).toHaveBeenCalledWith('t1'))
    await waitFor(() => expect(screen.getByText('1/2')).toBeTruthy())
    await waitFor(() => expect(set).toHaveBeenCalledWith('cairn-find-active', expect.anything()), {
      timeout: 10_000,
    })
  })

  it('keeps the data count when the rendered text does not contain the match', async () => {
    function Mismatch() {
      const root = useRef<HTMLDivElement>(null)
      return (
        <>
          <div ref={root}>
            <div data-stream-turn="t1">渲染文本不同</div>
          </div>
          <FindBar
            open
            root={root}
            revision={0}
            focusToken={0}
            turns={[{ turnId: 't1', text: 'cairn', lower: 'cairn' }]}
            onRevealTurn={() => {}}
            onClose={() => {}}
          />
        </>
      )
    }
    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Mismatch />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(screen.getByText('1/1')).toBeTruthy())
  })

  it('stops retrying when the matched turn never renders', async () => {
    const onRevealTurn = vi.fn()
    function Missing() {
      const root = useRef<HTMLDivElement>(null)
      return (
        <>
          <div ref={root}>
            <div data-stream-turn="t1">没有命中</div>
          </div>
          <FindBar
            open
            root={root}
            revision={0}
            focusToken={0}
            turns={[
              { turnId: 't1', text: 'nothing', lower: 'nothing' },
              { turnId: 't2', text: 'cairn', lower: 'cairn' },
            ]}
            onRevealTurn={onRevealTurn}
            onClose={() => {}}
          />
        </>
      )
    }
    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Missing />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(screen.getByText('1/1')).toBeTruthy())
    await waitFor(() => expect(onRevealTurn.mock.calls.length).toBeGreaterThanOrEqual(20), {
      timeout: 3000,
    })
    expect(screen.getByText('1/1')).toBeTruthy()
  })

  it('cancels pending reveal retries when the bar closes', async () => {
    const onRevealTurn = vi.fn()
    function Missing() {
      const root = useRef<HTMLDivElement>(null)
      return (
        <>
          <div ref={root}>
            <div data-stream-turn="t1">没有命中</div>
          </div>
          <FindBar
            open
            root={root}
            revision={0}
            focusToken={0}
            turns={[{ turnId: 't2', text: 'cairn', lower: 'cairn' }]}
            onRevealTurn={onRevealTurn}
            onClose={() => {}}
          />
        </>
      )
    }
    const user = userEvent.setup()
    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Missing />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    await waitFor(() => expect(onRevealTurn).toHaveBeenCalled())
    const calls = onRevealTurn.mock.calls.length
    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <div />
      </I18nextProvider>,
    )
    await new Promise((resolve) => setTimeout(resolve, 120))
    expect(onRevealTurn.mock.calls.length).toBe(calls)
  })

  it('expands a collapsed group in data mode before scrolling to the match', async () => {
    Element.prototype.scrollIntoView = vi.fn()
    function Collapsed() {
      const root = useRef<HTMLDivElement>(null)
      return (
        <>
          <div ref={root}>
            <div data-stream-turn="t1">
              <Collapsible defaultOpen={false}>
                <CollapsibleTrigger>展开活动</CollapsibleTrigger>
                <CollapsibleContent forceMount>隐藏的 cairn</CollapsibleContent>
              </Collapsible>
            </div>
          </div>
          <FindBar
            open
            root={root}
            revision={0}
            focusToken={0}
            turns={[{ turnId: 't1', text: '隐藏的 cairn', lower: '隐藏的 cairn' }]}
            onRevealTurn={() => {}}
            onClose={() => {}}
          />
        </>
      )
    }
    const user = userEvent.setup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Collapsed />
      </I18nextProvider>,
    )
    await user.type(screen.getByLabelText('在对话中查找'), 'cairn')
    const trigger = screen.getByRole('button', { name: '展开活动' })
    await waitFor(() => expect(trigger.getAttribute('data-state')).toBe('open'))
  })

  it('clears results immediately when query is emptied or root is null', async () => {
    const user = userEvent.setup()
    renderBar({ open: true })
    const input = screen.getByLabelText('在对话中查找')
    await user.type(input, '没有')
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(screen.getByText('无结果')).toBeTruthy()
    await user.clear(input)
    expect(screen.queryByText('无结果')).toBeNull()

    const nullRoot = { current: null }
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <FindBar open root={nullRoot} revision={0} focusToken={0} onClose={() => {}} />
      </I18nextProvider>,
    )
    const inputs = screen.getAllByLabelText('在对话中查找')
    await user.type(inputs[1]!, 'cairn')
    expect(screen.queryByText('1/1')).toBeNull()
  })
})
