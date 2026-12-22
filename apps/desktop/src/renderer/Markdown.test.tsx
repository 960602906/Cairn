// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Markdown } from './Markdown.js'

afterEach(() => {
  cleanup()
})

describe('Markdown 路径解析', () => {
  it('debounces resolution before making inline paths clickable', async () => {
    const resolvePaths = vi.fn(async () => new Map([['src/a.ts', 'src/a.ts']]))
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={'看 `src/a.ts:12`'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
        debounceMs={5}
      />,
    )

    await waitFor(() => expect(resolvePaths).toHaveBeenCalledWith(['src/a.ts']))
    const button = await waitFor(() => getByRole('button', { name: 'src/a.ts:12' }))
    fireEvent.click(button)
    expect(onOpenFile).toHaveBeenCalledWith('src/a.ts', 12)
  })

  it('makes file names in prose clickable, resolved to the real project path', async () => {
    const resolvePaths = vi.fn(
      async () =>
        new Map([
          ['SettingsPanel.tsx', 'apps/desktop/src/renderer/SettingsPanel.tsx'],
          ['renderer-gateway.ts', 'apps/desktop/src/main/services/renderer-gateway.ts'],
        ]),
    )
    const onOpenFile = vi.fn()
    const { getByRole, queryByRole } = render(
      <Markdown
        text={'改了 SettingsPanel.tsx 和 renderer-gateway.ts:604，还有 missing.ts'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    await waitFor(() =>
      expect(resolvePaths).toHaveBeenCalledWith([
        'SettingsPanel.tsx',
        'renderer-gateway.ts',
        'missing.ts',
      ]),
    )
    fireEvent.click(getByRole('button', { name: 'SettingsPanel.tsx' }))
    expect(onOpenFile).toHaveBeenCalledWith(
      'apps/desktop/src/renderer/SettingsPanel.tsx',
      undefined,
    )
    fireEvent.click(getByRole('button', { name: 'renderer-gateway.ts:604' }))
    expect(onOpenFile).toHaveBeenLastCalledWith(
      'apps/desktop/src/main/services/renderer-gateway.ts',
      604,
    )
    // 解析不到的文件名保持普通文字，不再是链接。
    expect(queryByRole('button', { name: 'missing.ts' })).toBeNull()
    expect(queryByRole('link', { name: 'missing.ts' })).toBeNull()
  })

  it('accepts a bare file name in inline code', async () => {
    const resolvePaths = vi.fn(async () => new Map([['README.md', 'docs/README.md']]))
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown text={'见 `README.md`'} resolvePaths={resolvePaths} onOpenFile={onOpenFile} />,
    )
    fireEvent.click(await waitFor(() => getByRole('button', { name: 'README.md' })))
    expect(resolvePaths).toHaveBeenCalledWith(['README.md'])
    expect(onOpenFile).toHaveBeenCalledWith('docs/README.md', undefined)
  })

  it('ignores a path check that finishes after unmount', async () => {
    let resolve!: (paths: ReadonlyMap<string, string>) => void
    const pending = new Promise<ReadonlyMap<string, string>>((done) => {
      resolve = done
    })
    const { unmount } = render(
      <Markdown text={'`src/a.ts`'} resolvePaths={() => pending} onOpenFile={vi.fn()} />,
    )
    unmount()
    await act(async () => {
      resolve(new Map([['src/a.ts', 'src/a.ts']]))
      await pending
    })
  })

  it('resolves cached paths synchronously on remount without repeating IPC', async () => {
    const resolvePaths = vi.fn(async () => new Map([['src/a.ts', 'src/a.ts']]))
    const onOpenFile = vi.fn()
    const first = render(
      <Markdown
        text={'见 `src/a.ts` 与 `src/missing.ts`'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )
    await waitFor(() => expect(first.getByRole('button', { name: 'src/a.ts' })).toBeTruthy())
    expect(resolvePaths).toHaveBeenCalledTimes(1)
    first.unmount()

    const second = render(
      <Markdown
        text={'再次见 `src/a.ts` 与 `src/missing.ts`'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )
    // 首帧同步从缓存命中，无需等待异步微任务，也不再调用 resolvePaths。
    expect(second.getByRole('button', { name: 'src/a.ts' })).toBeTruthy()
    expect(resolvePaths).toHaveBeenCalledTimes(1)
  })
})

describe('Markdown 本地文件链接', () => {
  it('makes a relative image link clickable and opens the resolved file', async () => {
    const link = '.cache/model-picker-shots/model-picker-partial-recent-light.png'
    const target = `.worktrees/model-picker-groups/${link}`
    const resolvePaths = vi.fn(async () => new Map([[link, target]]))
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={`[model-picker-partial-recent-light.png](${link})`}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    const button = await waitFor(() =>
      getByRole('button', { name: 'model-picker-partial-recent-light.png' }),
    )
    expect(button.querySelector('img')).toBeTruthy()
    fireEvent.click(button)
    expect(onOpenFile).toHaveBeenCalledWith(target, undefined)
    expect(resolvePaths).toHaveBeenCalledWith([
      'model-picker-partial-recent-light.png',
      '.cache/model-picker-shots/model-picker-partial-recent-light.png',
    ])
  })

  it('recognises file:// links and strips query and fragment before resolving', async () => {
    const absolute = '/Users/me/repo/.cache/shot.png'
    const resolvePaths = vi.fn(async () => new Map([[absolute, absolute]]))
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={`[shot](file://${absolute}?raw=1#L7)`}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'shot' })))
    expect(resolvePaths).toHaveBeenCalledWith([absolute])
    expect(onOpenFile).toHaveBeenCalledWith(absolute, 7)
  })

  it('keeps line numbers from :line and #L anchors', async () => {
    const resolvePaths = vi.fn(
      async () =>
        new Map([
          ['src/a.ts', 'apps/src/a.ts'],
          ['src/b.ts', 'apps/src/b.ts'],
        ]),
    )
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={'[第一个](src/a.ts:12)\n\n[第二个](src/b.ts#L34-L40)'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    fireEvent.click(await waitFor(() => getByRole('button', { name: '第一个' })))
    expect(onOpenFile).toHaveBeenLastCalledWith('apps/src/a.ts', 12)
    fireEvent.click(getByRole('button', { name: '第二个' }))
    expect(onOpenFile).toHaveBeenLastCalledWith('apps/src/b.ts', 34)
    expect(resolvePaths).toHaveBeenCalledWith(['src/a.ts', 'src/b.ts'])
  })

  it('resolves percent-encoded link paths', async () => {
    const target = '.cache/model-picker/shot.png'
    const resolvePaths = vi.fn(async () => new Map([[target, target]]))
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={'[shot](.cache/model%2Dpicker%2Fshot.png)'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'shot' })))
    expect(resolvePaths).toHaveBeenCalledWith([target])
    expect(onOpenFile).toHaveBeenCalledWith(target, undefined)
  })

  it('renders unresolved local links as plain text and keeps http links external', async () => {
    const resolvePaths = vi.fn(async () => new Map<string, string>())
    const onOpenFile = vi.fn()
    const { getByRole, getByText, queryByRole } = render(
      <Markdown
        text={'[缺失](.cache/missing.png) [官网](https://example.com/docs) [邮件](mailto:a@b.com)'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    await waitFor(() => expect(resolvePaths).toHaveBeenCalledWith(['.cache/missing.png']))
    const missing = getByText('缺失')
    expect(missing.tagName).toBe('SPAN')
    expect(queryByRole('button', { name: '缺失' })).toBeNull()
    expect(queryByRole('link', { name: '缺失' })).toBeNull()

    const external = getByRole('link', { name: '官网' })
    expect(external.getAttribute('href')).toBe('https://example.com/docs')
    expect(external.getAttribute('target')).toBe('_blank')
    expect(external.getAttribute('rel')).toBe('noreferrer')
    expect(external.className).toContain('[overflow-wrap:anywhere]')
    const mail = getByRole('link', { name: '邮件' })
    expect(mail.getAttribute('href')).toBe('mailto:a@b.com')
    fireEvent.click(external)
    expect(onOpenFile).not.toHaveBeenCalled()
  })

  it('wraps bare autolink URLs for overflow inside the message column', () => {
    const longUrl =
      'http://120.78.154.28:40008/doc.html#/jlt/%E6%B1%A1%E6%9F%93%E7%9B%91%E6%B5%8B/%E6%9F%A5%E8%AF%A2%E6%B1%A1%E6%9F%93%E7%89%A9%E5%AE%9E%E6%97%B6%E6%95%B0%E6%8D%AE'
    const { getByRole } = render(<Markdown text={longUrl} />)
    const link = getByRole('link')
    expect(link.getAttribute('href')).toBe(longUrl)
    expect(link.className).toContain('[overflow-wrap:anywhere]')
  })

  it('renders local links as plain text when path resolution is unavailable', () => {
    const { getByText, queryByRole } = render(
      <Markdown text={'[截图](.cache/shot.png) [官网](https://example.com)'} />,
    )

    expect(getByText('截图').tagName).toBe('SPAN')
    expect(queryByRole('link', { name: '截图' })).toBeNull()
    expect(queryByRole('link', { name: '官网' })).toBeTruthy()
  })

  it('keeps existing #cairn-file references and inline-code references working', async () => {
    const resolvePaths = vi.fn(
      async () =>
        new Map([
          ['src/a.ts', 'apps/src/a.ts'],
          ['src/b.ts', 'apps/src/b.ts'],
        ]),
    )
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={'见 src/a.ts 和 `src/b.ts:5`'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'src/a.ts' })))
    expect(onOpenFile).toHaveBeenLastCalledWith('apps/src/a.ts', undefined)
    fireEvent.click(getByRole('button', { name: 'src/b.ts:5' }))
    expect(onOpenFile).toHaveBeenLastCalledWith('apps/src/b.ts', 5)
    expect(resolvePaths).toHaveBeenCalledWith(['src/a.ts', 'src/b.ts'])
  })

  it('falls back to the parsed path when a link has no text label', async () => {
    const resolvePaths = vi.fn(async () => new Map([['src/a.ts', 'apps/src/a.ts']]))
    const onOpenFile = vi.fn()
    const { getByRole } = render(
      <Markdown
        text={'[![图标](pic.png)](src/a.ts#L9)'}
        resolvePaths={resolvePaths}
        onOpenFile={onOpenFile}
      />,
    )

    fireEvent.click(await waitFor(() => getByRole('button', { name: 'src/a.ts:9' })))
    expect(onOpenFile).toHaveBeenCalledWith('apps/src/a.ts', 9)
  })
})
