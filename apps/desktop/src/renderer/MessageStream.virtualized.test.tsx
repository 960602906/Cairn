// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react'
import { useRef, useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView, reduceSessionEvents } from '@cairn/core'
import type { EventEnvelope } from '@cairn/protocol'
import { createI18n } from '@cairn/i18n'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import type { SessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'
import { MessageStream } from './MessageStream.js'
import type { TurnScrollHandle } from './message-stream/virtualization.js'

const model = { providerId: 'fake', modelId: 'fake-1' }
const limits = { maxStepsPerTurn: 50, maxTurnDurationMs: 1_800_000, maxConsecutiveToolErrors: 5 }
const text = (value: string) => [{ type: 'text' as const, text: value }]

const ev = (seq: number, type: string, payload: object, turnId: string): EventEnvelope =>
  ({ v: 1, sessionId: 's1', runId: 'r1', turnId, ts: seq, seq, type, payload }) as EventEnvelope

/** 101 轮 = 202 条消息，刚超过虚拟化阈值。 */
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
  delete (Element.prototype as { scrollTo?: unknown }).scrollTo
})

describe('MessageStream 虚拟滚动', () => {
  it('长会话注册轮次定位句柄，能处理已渲染、未渲染与不存在的轮次', () => {
    Element.prototype.scrollIntoView = vi.fn()
    const stream = longView()
    const store = createStore<Record<string, unknown>>(() => ({
      activeSessionId: undefined,
      awaitingTurn: {},
      approvals: {},
      settings: { providers: [] },
      agents: [],
      sendPrompt: vi.fn(),
    })) as unknown as SessionStore

    function Harness() {
      const scroller = useRef<HTMLDivElement>(null)
      const navigation = useRef<TurnScrollHandle | null>(null)
      const [called, setCalled] = useState('')
      return (
        <div ref={scroller} style={{ height: 600, overflowY: 'auto' }}>
          <MessageStream view={stream} scroller={scroller} turnScrollRef={navigation} />
          <button
            type="button"
            onClick={() => {
              if (navigation.current === null) return
              navigation.current.scrollToTurn('t100')
              setCalled('jump')
            }}
          >
            jump
          </button>
          <button
            type="button"
            onClick={() => {
              if (navigation.current === null) return
              navigation.current.scrollToTurn('missing')
              setCalled('missing')
            }}
          >
            missing
          </button>
          <span data-testid="called">{called}</span>
        </div>
      )
    }

    const { getByRole, getByTestId } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store}>
          <Harness />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    // 句柄已注册：点击后能调用到它（未渲染轮次只做估算跳转）。
    act(() => getByRole('button', { name: 'jump' }).click())
    expect(getByTestId('called').textContent).toBe('jump')
    // 不存在的轮次也不抛错。
    act(() => getByRole('button', { name: 'missing' }).click())
    expect(getByTestId('called').textContent).toBe('missing')
  })
})
