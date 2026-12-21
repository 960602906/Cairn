// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createSessionView } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { RpcError, type FileChangeSummary, type FileContent } from '@cairn/protocol'
import type { MainApi } from './api.js'
import { fileDiff } from './diff-model.js'
import { combineContent, SessionChangesPanel, TurnChanges } from './FileChanges.js'
import { createSessionStore } from './session-store.js'
import { SessionStoreProvider } from './store-context.js'

const i18n = createI18n('zh-CN')
afterEach(cleanup)

const change = (over: Partial<FileChangeSummary>): FileChangeSummary => ({
  changeId: 'c1',
  path: 'src/a.ts',
  kind: 'modify',
  status: 'pending',
  turnId: 't1',
  hunks: [],
  added: 1,
  removed: 1,
  createdAt: 1,
  ...over,
})
const text = (t: string): FileContent => ({ kind: 'text', text: t })

const CHANGES = [
  change({ changeId: 'a1', path: 'src/a.ts' }),
  change({ changeId: 'n1', path: 'src/new.ts', kind: 'create', added: 2, removed: 0 }),
  change({ changeId: 'a2', path: 'src/a.ts', added: 1, removed: 0 }),
  change({ changeId: 'o1', path: 'old.md', kind: 'modify', turnId: 't0' }),
]
const CONTENT: Record<string, { before?: FileContent; after?: FileContent }> = {
  a1: { before: text('one\ntwo\n'), after: text('one\nTWO\n') },
  a2: { before: text('one\nTWO\n'), after: text('one\nTWO\nthree\n') },
  n1: { after: text('x\ny\n') },
  o1: { before: text('a'), after: text('b') },
}

function setup({ busy = false, fail = {} as Record<string, unknown>, initial = CHANGES } = {}) {
  let changes = initial
  const request = vi.fn(
    async (
      method: string,
      params: { changeId?: string; changeIds?: string[]; hunkIndex?: number },
    ) => {
      if (fail[method]) throw fail[method]
      if (method === 'changes.content') return CONTENT[params.changeId!]
      if (method === 'changes.list') return { changes }
      if (method === 'changes.revert') {
        changes = changes.map((c) =>
          params.changeIds!.includes(c.changeId) ? { ...c, status: 'reverted' as const } : c,
        )
        return { changes: [] }
      }
      if (method === 'changes.revertHunk') {
        changes = changes.map((c) =>
          c.changeId === params.changeId
            ? {
                ...c,
                hunks: c.hunks.map((h, index) =>
                  index === params.hunkIndex ? { ...h, status: 'reverted' as const } : h,
                ),
              }
            : c,
        )
        return { changes: [] }
      }
      return {}
    },
  )
  const api = { ready: () => Promise.resolve(), request, on: () => () => {} } as unknown as MainApi
  const store = createSessionStore(api)
  store.setState({
    changes: { s1: changes },
    views: { s1: createSessionView('s1') },
    awaitingTurn: busy ? { s1: true } : {},
  })
  const wrap = (ui: ReactNode) =>
    render(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={store}>{ui}</SessionStoreProvider>
      </I18nextProvider>,
    )
  return { request, store, wrap }
}

const rowButton = (name: RegExp) => screen.getByRole('button', { name })

describe('TurnChanges', () => {
  it('列出这一轮改动的文件与合计；没有改动时不显示', async () => {
    const { wrap } = setup()
    const { rerender } = wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    const card = screen.getByRole('region', { name: '本轮变更' })
    expect(within(card).getByText('2 个文件')).toBeTruthy()
    expect(card.querySelector('header')!.textContent).toContain('+4 −1')
    const rows = within(card).getAllByRole('button')
    expect(rows.map((r) => r.textContent)).toEqual(['src/a.ts+2 −1', 'src/new.ts新文件+2 −0'])
    // 图标映射在首次渲染之后异步加载。
    await waitFor(() =>
      expect([...card.querySelectorAll('img')].map((icon) => icon.getAttribute('src'))).toEqual([
        './typescript.svg',
        './typescript.svg',
      ]),
    )
    rerender(
      <I18nextProvider i18n={i18n}>
        <SessionStoreProvider store={setup().store}>
          <TurnChanges sessionId="s1" turnId="nope" />
        </SessionStoreProvider>
      </I18nextProvider>,
    )
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('新文件标记与文件名分组裁剪，长文件名不会叠到标记上', () => {
    const longPath = `apps/desktop/src/main/services/${'folders-'.repeat(6)}test.ts`
    const { wrap } = setup({
      initial: [change({ changeId: 'n1', path: longPath, kind: 'create', added: 2, removed: 0 })],
    })
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    const card = screen.getByRole('region', { name: '本轮变更' })
    const badge = within(card).getByText('新文件')
    const group = badge.parentElement!
    expect(group.className).toMatch(/\bmin-w-0\b/)
    expect(group.className).toMatch(/overflow-hidden/)
    const pathRoot = group.querySelector<HTMLElement>('[title]')
    expect(pathRoot?.getAttribute('title')).toBe(longPath)
    expect(pathRoot?.className).toMatch(/overflow-hidden/)
    expect(group.contains(pathRoot)).toBe(true)
    expect(badge.previousElementSibling).toBe(pathRoot)
  })

  it('文件很多时先列 8 个，可展开其余再收起', async () => {
    const many = Array.from({ length: 12 }, (_, index) =>
      change({ changeId: `m${index}`, path: `src/f${index}.ts` }),
    )
    const { wrap } = setup({ initial: many })
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    const card = screen.getByRole('region', { name: '本轮变更' })
    const fileRows = () =>
      within(card)
        .getAllByRole('button')
        .filter((button) => button.textContent?.startsWith('src/f'))
    expect(fileRows()).toHaveLength(8)
    expect(fileRows().at(-1)?.textContent).toContain('src/f7.ts')

    const more = within(card).getByRole('button', { name: '展开其余 4 个文件' })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    await userEvent.click(more)
    expect(fileRows()).toHaveLength(12)
    expect(fileRows().at(-1)?.textContent).toContain('src/f11.ts')

    const less = within(card).getByRole('button', { name: '收起' })
    expect(less.getAttribute('aria-expanded')).toBe('true')
    await userEvent.click(less)
    expect(fileRows()).toHaveLength(8)
    expect(within(card).getByRole('button', { name: '展开其余 4 个文件' })).toBeTruthy()
  })

  it('点击文件展开 diff：取最早一次改动之前与最后一次改动之后的内容', async () => {
    const { wrap, request } = setup()
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^src\/a\.ts/))
    expect(rowButton(/^src\/a\.ts/).getAttribute('aria-expanded')).toBe('true')
    const diff = await screen.findByRole('figure', { name: '差异：src/a.ts' })
    await waitFor(() => expect(diff.querySelectorAll('[data-type="add"]')).toHaveLength(2))
    expect(request).toHaveBeenCalledWith('changes.content', { sessionId: 's1', changeId: 'a1' })
    expect(request).toHaveBeenCalledWith('changes.content', { sessionId: 's1', changeId: 'a2' })
    await userEvent.click(rowButton(/^src\/a\.ts/))
    expect(screen.queryByRole('figure')).toBeNull()
  })

  it('给了 onOpenFile 时点击文件交给右侧打开，不再展开行内 diff', async () => {
    const { wrap, request } = setup()
    const onOpenFile = vi.fn()
    wrap(<TurnChanges sessionId="s1" turnId="t1" onOpenFile={onOpenFile} />)
    await userEvent.click(rowButton(/^src\/a\.ts/))
    expect(onOpenFile).toHaveBeenCalledWith('src/a.ts')
    expect(screen.queryByRole('figure')).toBeNull()
    expect(request).not.toHaveBeenCalledWith('changes.content', expect.anything())
  })

  it('给了 onOpenChangeFile 时优先用它打开改动视图，不再展开行内 diff', async () => {
    const { wrap, request } = setup()
    const onOpenFile = vi.fn()
    const onOpenChangeFile = vi.fn()
    wrap(
      <TurnChanges
        sessionId="s1"
        turnId="t1"
        onOpenFile={onOpenFile}
        onOpenChangeFile={onOpenChangeFile}
      />,
    )
    await userEvent.click(rowButton(/^src\/a\.ts/))
    expect(onOpenChangeFile).toHaveBeenCalledWith('src/a.ts')
    expect(onOpenFile).not.toHaveBeenCalled()
    expect(screen.queryByRole('figure')).toBeNull()
    expect(request).not.toHaveBeenCalledWith('changes.content', expect.anything())
  })

  it('只有一次改动时只读取一次内容；读取失败时说明', async () => {
    const { wrap, request } = setup({
      fail: { 'changes.content': new RpcError('changes.blob_missing') },
    })
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^src\/new\.ts/))
    expect(await screen.findByText('无法读取改动内容')).toBeTruthy()
    expect(request.mock.calls.filter(([m]) => m === 'changes.content')).toHaveLength(1)
  })

  it('撤销此文件：确认后撤销这个文件的全部改动，列表随之更新', async () => {
    const { wrap, request } = setup()
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^src\/a\.ts/))
    await userEvent.click(await screen.findByRole('button', { name: '撤销此文件' }))
    const dialog = await screen.findByRole('dialog', { name: '撤销对这个文件的改动？' })
    expect(
      within(dialog).getByText('文件会恢复为改动之前的内容。其他文件和对话记录不受影响。'),
    ).toBeTruthy()
    await userEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(request).not.toHaveBeenCalledWith('changes.revert', expect.anything())

    await userEvent.click(screen.getByRole('button', { name: '撤销此文件' }))
    const again = await screen.findByRole('dialog')
    await userEvent.click(within(again).getByRole('button', { name: '撤销此文件' }))
    expect(request).toHaveBeenCalledWith('changes.revert', {
      sessionId: 's1',
      changeIds: ['a1', 'a2'],
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: /^src\/a\.ts/ })).toBeNull())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('新建的文件撤销后会被删除（确认框写明）', async () => {
    const { wrap } = setup()
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^src\/new\.ts/))
    await userEvent.click(await screen.findByRole('button', { name: '撤销此文件' }))
    expect(
      await screen.findByText('这个文件是新建的，撤销后会被删除。其他文件和对话记录不受影响。'),
    ).toBeTruthy()
  })

  it('一条改动的两块可以单独撤销，部分撤销后显示已撤销的块数', async () => {
    const before = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'].join('\n')
    const after = before.replace('c', 'C').replace('k', 'K')
    const headers = fileDiff(before, after).segments.flatMap((segment) =>
      segment.kind === 'hunk' ? [segment.header] : [],
    )
    CONTENT['h1'] = { before: text(before), after: text(after) }
    const { wrap, request } = setup({
      initial: [
        change({
          changeId: 'h1',
          path: 'notes.txt',
          hunks: headers.map(({ oldStart, oldLines, newStart, newLines }) => ({
            oldStart,
            oldLines,
            newStart,
            newLines,
          })),
          added: 2,
          removed: 2,
        }),
      ],
    })
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^notes\.txt/))
    const diff = await screen.findByRole('figure', { name: '差异：notes.txt' })
    const buttons = within(diff).getAllByRole('button', { name: '撤销此块' })
    expect(buttons).toHaveLength(2)
    await userEvent.click(buttons[0]!)
    expect(request).toHaveBeenCalledWith('changes.revertHunk', {
      sessionId: 's1',
      changeId: 'h1',
      hunkIndex: 0,
    })
    expect(await screen.findAllByText('已撤销 1/2 块')).toHaveLength(2)
    expect(within(diff).getByText('已撤销')).toBeTruthy()
    expect(within(diff).getAllByRole('button', { name: '撤销此块' })).toHaveLength(1)
  })

  it('会话正在运行时不能撤销', async () => {
    const { wrap } = setup({ busy: true })
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^src\/a\.ts/))
    const button = (await screen.findByRole('button', { name: '撤销此文件' })) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })

  it('还没有会话投影时不能撤销', async () => {
    const { wrap, store } = setup()
    store.setState({ views: {} })
    wrap(<TurnChanges sessionId="s1" turnId="t1" />)
    await userEvent.click(rowButton(/^src\/a\.ts/))
    const button = (await screen.findByRole('button', { name: '撤销此文件' })) as HTMLButtonElement
    expect(button.disabled).toBe(true)
  })
})

describe('SessionChangesPanel', () => {
  it('列出本会话所有改动的文件与增删数', async () => {
    const { wrap } = setup()
    wrap(<SessionChangesPanel sessionId="s1" />)
    const panel = screen.getByRole('region', { name: '本会话的改动' })
    expect(panel.querySelector('header')!.textContent).toBe('本会话的改动3 个文件+5 −2')
    expect(
      within(panel)
        .getAllByRole('button')
        .map((b) => b.textContent),
    ).toEqual(['src/a.ts+2 −1', 'src/new.ts新文件+2 −0', 'old.md+1 −1'])
  })

  it('点击文件交给 onOpenChangeFile 打开改动视图', async () => {
    const { wrap } = setup()
    const onOpenChangeFile = vi.fn()
    wrap(<SessionChangesPanel sessionId="s1" onOpenChangeFile={onOpenChangeFile} />)
    const panel = screen.getByRole('region', { name: '本会话的改动' })
    await userEvent.click(within(panel).getByRole('button', { name: /^src\/new\.ts/ }))
    expect(onOpenChangeFile).toHaveBeenCalledWith('src/new.ts')
  })

  it('没有改动时显示空状态', () => {
    const { wrap, store } = setup()
    store.setState({ changes: {} })
    wrap(<SessionChangesPanel sessionId="s1" />)
    expect(screen.getByText('还没有文件改动。')).toBeTruthy()
  })
})

describe('combineContent', () => {
  it('二进制、过大与文本', () => {
    expect(combineContent({ kind: 'binary', size: 1 }, text('a'))).toEqual({ state: 'binary' })
    expect(combineContent(undefined, { kind: 'too_large', size: 1 })).toEqual({
      state: 'too_large',
    })
    expect(combineContent(undefined, text('a'))).toEqual({ state: 'ready', before: '', after: 'a' })
  })
})
