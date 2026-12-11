// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import type * as ReactVirtual from '@tanstack/react-virtual'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { MessageStream } from './MessageStream.js'
import type { TurnScrollHandle } from './message-stream/virtualization.js'

/**
 * jsdom 没有布局，真实虚拟列表量不到尺寸、不会渲染任何行。这里让虚拟列表固定返回
 * 每轮的第一个单元和末尾单元：一轮只渲染一部分（覆盖 `data-turn-partial`），
 * 末尾单元则覆盖虚拟列表里 tail 单元的渲染路径。
 */
vi.mock('@tanstack/react-virtual', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactVirtual>()
  return {
    ...actual,
    useVirtualizer: (options: { count: number; getItemKey: (index: number) => string }) => ({
      getVirtualItems: () =>
        Array.from({ length: options.count }, (_, index) => index)
          .filter((index) => index % 2 === 0 || index === options.count - 1)
          .map((index) => ({
            index,
            key: options.getItemKey(index),
            start: index * 100,
            size: 100,
            end: index * 100 + 100,
            lane: 0,
          })),
      getTotalSize: () => options.count * 100,
      measureElement: () => {},
      scrollToIndex: () => {},
    }),
  }
})

const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (value: string) => [{ type: 'text' as const, text: value }]

const ev = (seq: number, type: string, payload: object, turnId: string): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

/** 101 轮 = 202 条消息，刚超过虚拟化阈值；每个单元各自属于某一轮。 */
function longView() {
  const events: EventEnvelope[] = [
    ev(
      1,
      'session.created',
      { projectId: 'p1', projectPath: '/w', workspacePath: '/w', title: 'x' },
      't0',
    ),
    ev(
      2,
      'run.created',
      { agent: { id: 'a', version: 1 }, model, mode: 'interactive', limits },
      't0',
    ),
  ]
  let seq = 3
  for (let turn = 0; turn < 101; turn++) {
    const turnId = `t${turn}`
    events.push(
      ev(seq++, 'message.user', { messageId: `u${turn}`, content: text(`问题 ${turn}`) }, turnId),
    )
    events.push(
      ev(
        seq++,
        'message.assistant.completed',
        { messageId: `a${turn}`, content: text(`回答 ${turn}`), model },
        turnId,
      ),
    )
  }
  return reduceSessionEvents(createSessionView('s1'), events)
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView
})

describe('MessageStream 虚拟滚动渲染', () => {
  it('渲染部分轮次与末尾单元，未完整渲染的轮次标记 partial', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const stream = longView()
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: undefined,
      awaitingTurn: {},
      approvals: {},
      changes: {},
      settings: { providers: [] },
      agents: [],
      sendPrompt: vi.fn(),
    })) as unknown as SessionStore

    const navigation = { current: null as TurnScrollHandle | null }
    function Harness() {
      const scroller = useRef<HTMLDivElement>(null)
      return (
        <div ref={scroller} style={{ height: 600, overflowY: 'auto' }}>
          <MessageStream view={stream} scroller={scroller} turnScrollRef={navigation} />
        </div>
      )
    }

    const { container } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <Harness />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    // 每轮只渲染了第一个单元，因此都带 partial 标记。
    const first = container.querySelector('[data-stream-turn="t0"]')
    expect(first?.hasAttribute('data-turn-start')).toBe(true)
    expect(first?.hasAttribute('data-turn-partial')).toBe(true)
    // 末尾单元（总单元数 = 202 个条目单元 + 1 个 tail）排在最后渲染。
    expect(container.querySelector('li[aria-posinset="203"]')).toBeTruthy()

    // 查找一个不存在的轮次：虚拟模式下按索引跳转会安全地放弃。
    act(() => navigation.current?.revealTurn?.('missing'))
    expect(container.querySelector('[data-stream-turn="missing"]')).toBeNull()
  })
})
