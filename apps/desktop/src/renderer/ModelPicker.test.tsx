// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import {
  thinkingIntensityFillPercent,
  thinkingIntensityTokenClasses,
} from './ThinkingIntensitySlider.js'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nextProvider } from 'react-i18next'
import { createStore } from 'zustand/vanilla'
import { createI18n } from '@cairn/i18n'
import type { ProviderConfig } from '@cairn/protocol'
import { SessionStoreProvider } from './store-context.js'
import type { SessionStore } from './session-store.js'
import {
  buildModelPickerRows,
  MODEL_PICKER_SEARCH_AFTER,
  MODEL_PICKER_VIRTUALIZE_AFTER,
  ModelPicker,
} from './ModelPicker.js'
import { enabledModelChoices } from './model-labels.js'
import { RECENT_MODELS_KEY, rememberRecentModel } from './recent-models.js'

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

const capabilities = {
  contextWindow: 100_000,
  maxOutputTokens: 8_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: false,
}

/** ~36 启用模型 + 每供应商一个停用：跨 openai / anthropic / gemini，用来压长列表行为。 */
function largeProviderFixture(): ProviderConfig[] {
  const kinds = ['openai', 'anthropic', 'gemini'] as const
  return kinds.map((kind) => ({
    id: `prov-${kind}`,
    kind,
    displayName: `供应商${kind}`,
    baseUrl: `https://${kind}.example`,
    models: [
      ...Array.from({ length: 12 }, (_, m) => ({
        id: `${kind}-m${m}`,
        displayName: `${kind.toUpperCase()} 模型 ${m}`,
        ...capabilities,
        ...(m === 0 ? { supportsReasoning: true, contextWindow: 200_000 } : {}),
        ...(m === 1 ? { supportsTools: false } : {}),
      })),
      {
        id: `${kind}-off`,
        displayName: `${kind} 停用`,
        enabled: false,
        ...capabilities,
      },
    ],
  }))
}

const providers: ProviderConfig[] = [
  {
    id: 'p1',
    kind: 'openai',
    displayName: '供应商一',
    baseUrl: 'https://example.com',
    models: [
      { id: 'fast', ...capabilities },
      { id: 'off', displayName: '停用模型', enabled: false, ...capabilities },
      {
        id: 'think',
        displayName: '思考',
        ...capabilities,
        supportsReasoning: true,
        contextWindow: 1_048_576,
      },
    ],
  },
  {
    id: 'p2',
    kind: 'anthropic',
    displayName: '供应商二',
    baseUrl: 'https://example.com',
    models: [{ id: 'strong', displayName: '强', ...capabilities, supportsTools: false }],
  },
]

const fast = { providerId: 'p1', modelId: 'fast' }
const strong = { providerId: 'p2', modelId: 'strong' }
const think = { providerId: 'p1', modelId: 'think' }

describe('buildModelPickerRows', () => {
  it('keeps full provider groups when recents are a subset of enabled models', () => {
    const choices = enabledModelChoices(providers)
    expect(choices.map((c) => c.name)).toEqual(['fast', '思考', '强'])

    const { rows, options } = buildModelPickerRows(choices, [strong, fast], '', '最近使用')
    expect(options.map((o) => o.name)).toEqual(['强', 'fast', 'fast', '思考', '强'])
    expect(rows.filter((r) => r.kind === 'header').map((r) => r.label)).toEqual([
      '最近使用',
      '供应商一',
      '供应商二',
    ])
    expect(
      rows
        .filter((r) => r.kind === 'option')
        .map((r) => (r.kind === 'option' ? r.choice.name : '')),
    ).toEqual(['强', 'fast', 'fast', '思考', '强'])
    const keys = rows.map((r) => r.key)
    expect(new Set(keys).size).toBe(keys.length)
    const p1 = rows.find((r) => r.kind === 'header' && r.key === 'provider:p1')
    expect(p1?.kind === 'header' ? p1.protocol : undefined).toBe('openai')
    const p2 = rows.find((r) => r.kind === 'header' && r.key === 'provider:p2')
    expect(p2?.kind === 'header' ? p2.protocol : undefined).toBe('anthropic')
  })

  it('hides the recent section when recents already cover all enabled models or have none', () => {
    const choices = enabledModelChoices(providers)

    const allRecent = buildModelPickerRows(choices, [strong, fast, think], '', '最近使用')
    expect(allRecent.rows.filter((r) => r.kind === 'header').map((r) => r.label)).toEqual([
      '供应商一',
      '供应商二',
    ])
    expect(allRecent.options.map((o) => o.name)).toEqual(['fast', '思考', '强'])

    const noRecent = buildModelPickerRows(
      choices,
      [{ providerId: 'p1', modelId: 'off' }],
      '',
      '最近使用',
    )
    expect(noRecent.rows.filter((r) => r.kind === 'header').map((r) => r.label)).toEqual([
      '供应商一',
      '供应商二',
    ])
    expect(noRecent.options.map((o) => o.name)).toEqual(['fast', '思考', '强'])
  })

  it('filters by display name, model id, and provider name without showing recents', () => {
    const choices = enabledModelChoices(providers)
    const byName = buildModelPickerRows(choices, [strong], '强', '最近')
    expect(byName.rows.filter((r) => r.kind === 'header').map((r) => r.label)).toEqual(['供应商二'])
    expect(byName.options.map((o) => o.name)).toEqual(['强'])
    expect(
      buildModelPickerRows(choices, [], 'fast', '最近').options.map((o) => o.ref.modelId),
    ).toEqual(['fast'])
    expect(
      buildModelPickerRows(choices, [], '供应商二', '最近').options.map((o) => o.name),
    ).toEqual(['强'])
    expect(buildModelPickerRows(choices, [strong], '没有', '最近').options).toEqual([])
  })
})

describe('ModelPicker', () => {
  it('shows only the short model name on the trigger', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={strong}
          fixed={false}
          disabled={false}
          open={false}
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    const trigger = screen.getByRole('button', { name: '模型：供应商二 · 强' })
    expect(trigger.textContent).toContain('强')
    expect(trigger.textContent).not.toContain('供应商二')
  })

  it('marks a fixed model', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed
          disabled={false}
          open={false}
          onOpenChange={() => {}}
          onSelect={() => {}}
          align="start"
        />
      </I18nextProvider>,
    )
    const trigger = screen.getByRole('button', { name: '模型：供应商一 · fast' })
    expect(trigger.getAttribute('title')).toBe('由 Agent 固定')
    expect(trigger.textContent).toContain('fast')
    expect(trigger.textContent).not.toContain('供应商一')
  })

  it('omits disabled models and still labels the current one', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    expect(screen.queryByRole('option', { name: /停用模型/ })).toBeNull()
    expect(screen.getByRole('option', { name: /^fast/ })).toBeTruthy()
    // 启用模型不足阈值时不显示搜索框。
    expect(screen.queryByRole('combobox', { name: '搜索模型' })).toBeNull()
  })

  it('shows search only when enabled models reach the threshold', () => {
    const nine: ProviderConfig[] = [
      {
        id: 'p',
        kind: 'openai',
        displayName: 'P',
        baseUrl: 'https://example.com',
        models: Array.from({ length: MODEL_PICKER_SEARCH_AFTER - 1 }, (_, i) => ({
          id: `m${i}`,
          displayName: `模型${i}`,
          ...capabilities,
        })),
      },
    ]
    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={nine}
          model={{ providerId: 'p', modelId: 'm0' }}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    expect(enabledModelChoices(nine)).toHaveLength(MODEL_PICKER_SEARCH_AFTER - 1)
    expect(screen.queryByRole('combobox', { name: '搜索模型' })).toBeNull()

    const ten: ProviderConfig[] = [
      {
        ...nine[0]!,
        models: [...nine[0]!.models, { id: 'm9', displayName: '模型9', ...capabilities }],
      },
    ]
    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={ten}
          model={{ providerId: 'p', modelId: 'm0' }}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    expect(enabledModelChoices(ten)).toHaveLength(MODEL_PICKER_SEARCH_AFTER)
    expect(screen.getByRole('combobox', { name: '搜索模型' })).toBeTruthy()
  })

  it('only emits a change for a different selection and records recents', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={onSelect}
        />
      </I18nextProvider>,
    )
    await user.click(screen.getByRole('option', { name: /^fast/ }))
    expect(onSelect).not.toHaveBeenCalled()
    expect(JSON.parse(window.localStorage.getItem(RECENT_MODELS_KEY) ?? '[]')).toEqual([fast])

    cleanup()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={onSelect}
        />
      </I18nextProvider>,
    )
    await user.click(screen.getByRole('option', { name: /强/ }))
    expect(onSelect).toHaveBeenCalledWith(strong)
    expect(JSON.parse(window.localStorage.getItem(RECENT_MODELS_KEY) ?? '[]')).toEqual([
      strong,
      fast,
    ])
  })

  it('shows a recent section alongside complete provider groups and protocol icons', async () => {
    rememberRecentModel(strong)
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('最近使用')).toBeTruthy()
    expect(screen.getByText('供应商一')).toBeTruthy()
    expect(screen.getByText('供应商二')).toBeTruthy()
    const list = screen.getByRole('listbox', { name: '下一轮使用的模型' })
    expect(
      within(list)
        .getAllByRole('option')
        .map((el) => el.textContent),
    ).toEqual([
      expect.stringContaining('强'),
      expect.stringContaining('fast'),
      expect.stringContaining('思考'),
      expect.stringContaining('强'),
    ])
  })

  it('hides the recent section when all enabled models are in recents', () => {
    rememberRecentModel(fast)
    rememberRecentModel(think)
    rememberRecentModel(strong)
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={strong}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    expect(screen.queryByText('最近使用')).toBeNull()
    expect(screen.getByText('供应商一')).toBeTruthy()
    expect(screen.getByText('供应商二')).toBeTruthy()
    const list = screen.getByRole('listbox', { name: '下一轮使用的模型' })
    expect(within(list).getAllByRole('option')).toHaveLength(3)
  })

  it('checks both occurrences of a duplicated selected model and handles focus, hover, and keyboard independently', async () => {
    const user = userEvent.setup()
    rememberRecentModel(strong)
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={strong}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    const list = screen.getByRole('listbox', { name: '下一轮使用的模型' })
    await waitFor(() => expect(document.activeElement).toBe(list))

    const strongOptions = within(list).getAllByRole('option', { name: /强/ })
    expect(strongOptions).toHaveLength(2)
    const [recentRow, groupedRow] = strongOptions as [HTMLElement, HTMLElement]
    expect(recentRow.getAttribute('aria-selected')).toBe('true')
    expect(groupedRow.getAttribute('aria-selected')).toBe('true')
    expect(recentRow.querySelector('svg')).not.toBeNull()
    expect(groupedRow.querySelector('svg')).not.toBeNull()
    expect(recentRow.id).not.toBe(groupedRow.id)

    expect(recentRow.getAttribute('data-active')).toBe('true')
    expect(groupedRow.getAttribute('data-active')).toBe('false')
    expect(list.getAttribute('aria-activedescendant')).toBe(recentRow.id)

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: /^fast/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: /思考/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{ArrowDown}')
    expect(groupedRow.getAttribute('data-active')).toBe('true')
    expect(recentRow.getAttribute('data-active')).toBe('false')
    expect(list.getAttribute('aria-activedescendant')).toBe(groupedRow.id)

    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('option', { name: /思考/ }).getAttribute('data-active')).toBe('true')

    fireEvent.mouseEnter(recentRow)
    expect(recentRow.getAttribute('data-active')).toBe('true')
    expect(groupedRow.getAttribute('data-active')).toBe('false')
    expect(list.getAttribute('aria-activedescendant')).toBe(recentRow.id)

    fireEvent.mouseEnter(groupedRow)
    expect(groupedRow.getAttribute('data-active')).toBe('true')
    expect(recentRow.getAttribute('data-active')).toBe('false')
    expect(list.getAttribute('aria-activedescendant')).toBe(groupedRow.id)
  })

  it('styles group headers stronger than model names with 28px header height and 14px icons', () => {
    rememberRecentModel(strong)
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    const recentHeader = screen.getByText('最近使用').parentElement!
    const providerHeader = screen.getByText('供应商一').parentElement!
    for (const header of [recentHeader, providerHeader]) {
      expect(header.className).toContain('text-code')
      expect(header.className).toContain('font-semibold')
      expect(header.className).toContain('text-fg2')
      expect(header.className).toContain('h-7')
      expect(header.style.height).toBe('28px')
    }
    expect(providerHeader.querySelector('svg')?.getAttribute('class')).toContain('size-3.5')

    const list = screen.getByRole('listbox', { name: '下一轮使用的模型' })
    const modelName = within(list).getByText('fast')
    expect(modelName.className).toContain('text-note')
    expect(modelName.className).toContain('text-fg')
    expect(modelName.className).not.toContain('text-ui')
  })

  it('lands on the current model so Enter does not switch away', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    function PickerHarness() {
      const [open, setOpen] = useState(false)
      return (
        <ModelPicker
          providers={providers}
          model={strong}
          fixed={false}
          disabled={false}
          open={open}
          onOpenChange={setOpen}
          onSelect={onSelect}
        />
      )
    }
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <PickerHarness />
      </I18nextProvider>,
    )
    await user.click(screen.getByRole('button', { name: '模型：供应商二 · 强' }))
    const list = await screen.findByRole('listbox', { name: '下一轮使用的模型' })
    await waitFor(() => expect(document.activeElement).toBe(list))
    expect(screen.queryByRole('combobox', { name: '搜索模型' })).toBeNull()
    const current = screen.getByRole('option', { name: /强/ })
    expect(current.getAttribute('data-active')).toBe('true')
    await user.keyboard('{Enter}')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('pins thinking level at the bottom and hides it without a session', () => {
    const onSelectThinkingLevel = vi.fn()
    const reasoning: ProviderConfig[] = [
      {
        id: 'p2',
        kind: 'openai',
        displayName: '供应商二',
        baseUrl: 'https://example.com',
        models: [{ id: 'strong', displayName: '强', ...capabilities, supportsReasoning: true }],
      },
    ]
    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={reasoning}
          model={strong}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
          thinkingLevel="low"
          onSelectThinkingLevel={onSelectThinkingLevel}
        />
      </I18nextProvider>,
    )
    const slider = screen.getByRole('slider', { name: '思考强度' })
    expect(screen.getByText('低')).toBeTruthy()
    fireEvent.keyDown(slider, { key: 'ArrowRight' })
    expect(onSelectThinkingLevel).toHaveBeenCalledWith('medium')

    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
          onSelectThinkingLevel={() => {}}
        />
      </I18nextProvider>,
    )
    expect(screen.getByText('思考强度')).toBeTruthy()
    expect(screen.getByText('当前模型不支持推理')).toBeTruthy()

    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    expect(screen.queryByText('思考强度')).toBeNull()
  })

  it('shows quiet capability chips from the model profile', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={think}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    const row = screen.getByRole('option', { name: /思考/ })
    expect(within(row).getByText('1M')).toBeTruthy()
    expect(within(row).getByTitle('思考')).toBeTruthy()
    expect(within(row).getByTitle('工具')).toBeTruthy()

    const plain = screen.getByRole('option', { name: /强/ })
    expect(within(plain).getByText('100k')).toBeTruthy()
    expect(within(plain).queryByTitle('工具')).toBeNull()
    expect(within(plain).queryByTitle('思考')).toBeNull()
  })

  it('shows the empty label when no model is configured', () => {
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={[]}
          model={undefined}
          fixed={false}
          disabled
          open={false}
          onOpenChange={() => {}}
          onSelect={() => {}}
        />
      </I18nextProvider>,
    )
    const trigger = screen.getByRole('button', { name: '模型：未配置模型' }) as HTMLButtonElement
    expect(trigger.disabled).toBe(true)
    expect(trigger.getAttribute('title')).toBeNull()
    expect(trigger.textContent).toContain('未配置模型')
  })

  it('navigates with the keyboard and returns focus on Escape', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    const returnFocus = vi.fn()
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open={open}
          onOpenChange={setOpen}
          onSelect={onSelect}
          returnFocus={returnFocus}
        />
      )
    }
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <Harness />
      </I18nextProvider>,
    )
    await user.click(screen.getByRole('button', { name: '模型：供应商一 · fast' }))
    const list = await screen.findByRole('listbox', { name: '下一轮使用的模型' })
    await waitFor(() => expect(document.activeElement).toBe(list))
    expect(screen.queryByRole('combobox', { name: '搜索模型' })).toBeNull()

    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: /思考/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('option', { name: /^fast/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('option', { name: /强/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith(strong)
    await waitFor(() => expect(returnFocus).toHaveBeenCalled())

    cleanup()
    const onOpenChange = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={providers}
          model={fast}
          fixed={false}
          disabled={false}
          open
          onOpenChange={onOpenChange}
          onSelect={() => {}}
          returnFocus={returnFocus}
        />
      </I18nextProvider>,
    )
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('listbox', { name: '下一轮使用的模型' }),
      ),
    )
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  it('virtualizes long lists and keeps arrow navigation working', async () => {
    const user = userEvent.setup()
    const many: ProviderConfig[] = Array.from({ length: 3 }, (_, p) => ({
      id: `prov-${p}`,
      kind: (['openai', 'anthropic', 'gemini'] as const)[p]!,
      displayName: `供应商${p}`,
      baseUrl: 'https://example.com',
      models: Array.from({ length: 8 }, (_, m) => ({
        id: `m${p}-${m}`,
        displayName: `模型${p}-${m}`,
        ...capabilities,
      })),
    }))
    const current = { providerId: 'prov-2', modelId: 'm2-7' }
    const onSelect = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={many}
          model={current}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={onSelect}
        />
      </I18nextProvider>,
    )
    const list = screen.getByRole('listbox', { name: '下一轮使用的模型' })
    // 虚拟列表只挂载可视附近的行，不会一次渲染全部 24 个 option。
    expect(within(list).getAllByRole('option').length).toBeLessThan(24)
    expect(screen.getByRole('option', { name: /模型2-7/ }).getAttribute('data-active')).toBe('true')
    fireEvent.scroll(list, { target: { scrollTop: 0 } })
    const search = screen.getByRole('combobox', { name: '搜索模型' })
    search.focus()
    await user.keyboard('{ArrowUp}')
    expect(screen.getByRole('option', { name: /模型2-6/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('option', { name: /模型2-7/ }).getAttribute('data-active')).toBe('true')
    await user.keyboard('{Enter}')
    // 当前项再按 Enter 不切换。
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('handles dozens of models across providers: search, recents, virtualization, pinned thinking', async () => {
    const user = userEvent.setup()
    const many = largeProviderFixture()
    const choices = enabledModelChoices(many)
    expect(choices).toHaveLength(36)
    expect(choices.every((c) => !c.name.includes('停用'))).toBe(true)

    const recentA = { providerId: 'prov-gemini', modelId: 'gemini-m3' }
    const recentB = { providerId: 'prov-openai', modelId: 'openai-m5' }
    rememberRecentModel(recentA)
    rememberRecentModel(recentB)
    const current = { providerId: 'prov-anthropic', modelId: 'anthropic-m0' }

    const { rows } = buildModelPickerRows(choices, [recentB, recentA], '', '最近使用')
    // 最近 2 + 最近头 1 + 三个供应商头 + 36 个分组模型 = 42 行，远超虚拟化阈值。
    expect(rows.length).toBeGreaterThan(MODEL_PICKER_VIRTUALIZE_AFTER)
    expect(rows.filter((r) => r.kind === 'header').map((r) => r.label)).toEqual([
      '最近使用',
      '供应商openai',
      '供应商anthropic',
      '供应商gemini',
    ])
    expect(
      rows
        .filter((r) => r.kind === 'header' && r.key.startsWith('provider:'))
        .map((r) => (r.kind === 'header' ? r.protocol : undefined)),
    ).toEqual(['openai', 'anthropic', 'gemini'])
    // 供应商分组始终完整保留全部启用模型，包含最近使用过的模型。
    const groupedKeys = rows
      .filter((r) => r.kind === 'option' && !r.key.startsWith('recent:'))
      .map((r) => (r.kind === 'option' ? `${r.choice.ref.providerId}/${r.choice.ref.modelId}` : ''))
    expect(groupedKeys).toHaveLength(36)
    expect(groupedKeys).toContain('prov-openai/openai-m5')
    expect(groupedKeys).toContain('prov-gemini/gemini-m3')

    const onSelectThinkingLevel = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={many}
          model={current}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
          thinkingLevel="medium"
          onSelectThinkingLevel={onSelectThinkingLevel}
        />
      </I18nextProvider>,
    )

    const trigger = screen.getByRole('button', {
      name: '模型：供应商anthropic · ANTHROPIC 模型 0',
    })
    expect(trigger.textContent).toContain('ANTHROPIC 模型 0')
    expect(trigger.textContent).not.toContain('供应商anthropic')
    expect(screen.queryByText(/停用/)).toBeNull()
    // 长列表必须显示搜索。
    expect(choices.length).toBeGreaterThanOrEqual(MODEL_PICKER_SEARCH_AFTER)
    expect(screen.getByRole('combobox', { name: '搜索模型' })).toBeTruthy()

    const list = screen.getByRole('listbox', { name: '下一轮使用的模型' })
    // 虚拟窗口：挂载的 option 远少于全部启用模型；外层垫高超过可视高度。
    const mountedNearCurrent = within(list).getAllByRole('option').length
    expect(mountedNearCurrent).toBeLessThan(choices.length)
    expect(mountedNearCurrent).toBeLessThanOrEqual(MODEL_PICKER_VIRTUALIZE_AFTER + 12)
    const spacer = list.firstElementChild as HTMLElement
    // 4 个分组头 * 28px + 38 个选项 * 32px = 1328px。
    expect(Number.parseInt(spacer.style.height, 10)).toBe(4 * 28 + 38 * 32)

    // 滚到顶部：最近分区可见，且带协议图标的供应商头出现在分组里。
    Object.defineProperty(list, 'scrollTop', { configurable: true, writable: true, value: 0 })
    fireEvent.scroll(list)
    await waitFor(() => expect(screen.getByText('最近使用')).toBeTruthy())
    expect(within(list).getAllByRole('option', { name: /OPENAI 模型 5/ })).toHaveLength(2)
    expect(within(list).getByRole('option', { name: /GEMINI 模型 3/ })).toBeTruthy()
    await waitFor(() => expect(screen.getByText('供应商openai')).toBeTruthy())
    expect(screen.getByText('供应商openai').parentElement?.querySelector('svg')).toBeTruthy()

    // 思考强度钉在 listbox 外的底部，不随列表滚走。
    const thinking = screen.getByRole('slider', { name: '思考强度' })
    expect(list.compareDocumentPosition(thinking) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(thinking.getAttribute('aria-valuenow')).toBe('1')
    expect(thinking.className).toMatch(new RegExp(thinkingIntensityTokenClasses('medium').soft))
    fireEvent.scroll(list, { target: { scrollTop: 800 } })
    expect(screen.getByRole('slider', { name: '思考强度' })).toBeTruthy()

    const search = screen.getByRole('combobox', { name: '搜索模型' })
    await user.clear(search)
    await user.type(search, 'gemini-m7')
    expect(
      within(list)
        .getAllByRole('option')
        .map((el) => el.textContent),
    ).toEqual([expect.stringContaining('GEMINI 模型 7')])
    expect(screen.queryByText('最近使用')).toBeNull()

    await user.clear(search)
    await user.type(search, '供应商anthropic')
    expect(
      within(list)
        .getAllByRole('option')
        .every((el) => el.textContent?.includes('ANTHROPIC')),
    ).toBe(true)
    expect(within(list).getAllByRole('option')).toHaveLength(12)
    expect(screen.getByText('供应商anthropic').parentElement?.querySelector('svg')).toBeTruthy()

    await user.clear(search)
    await user.type(search, 'OPENAI 模型 2')
    expect(within(list).getByRole('option', { name: /OPENAI 模型 2/ })).toBeTruthy()
  })

  it('does not select when Enter is pressed with an empty match list', async () => {
    const user = userEvent.setup()
    const onSelect = vi.fn()
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={largeProviderFixture()}
          model={{ providerId: 'prov-openai', modelId: 'openai-m0' }}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={onSelect}
        />
      </I18nextProvider>,
    )
    const search = screen.getByRole('combobox', { name: '搜索模型' })
    await user.type(search, '没有这个')
    expect(screen.getByText('没有匹配的模型')).toBeTruthy()
    await user.keyboard('{ArrowDown}')
    await user.keyboard('{Enter}')
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('keeps the popover open when the thinking slider changes', async () => {
    const onOpenChange = vi.fn()
    const onSelectThinkingLevel = vi.fn()
    const reasoning: ProviderConfig[] = [
      {
        id: 'p2',
        kind: 'openai',
        displayName: '供应商二',
        baseUrl: 'https://example.com',
        models: [{ id: 'strong', displayName: '强', ...capabilities, supportsReasoning: true }],
      },
    ]
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={reasoning}
          model={strong}
          fixed={false}
          disabled={false}
          open
          onOpenChange={onOpenChange}
          onSelect={() => {}}
          thinkingLevel="high"
          onSelectThinkingLevel={onSelectThinkingLevel}
        />
      </I18nextProvider>,
    )
    const slider = screen.getByRole('slider', { name: '思考强度' })
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(onSelectThinkingLevel).toHaveBeenCalledWith('medium')
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
    expect(screen.getByRole('listbox', { name: '下一轮使用的模型' })).toBeTruthy()
  })

  it('defaults to high in the slider and ignores model profile thinkingLevel', () => {
    const reasoning: ProviderConfig[] = [
      {
        id: 'p1',
        kind: 'openai',
        displayName: '供应商一',
        baseUrl: 'https://example.com',
        models: [
          {
            id: 'think',
            displayName: '思考',
            ...capabilities,
            supportsReasoning: true,
            thinkingLevel: 'low',
          },
        ],
      },
    ]
    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <ModelPicker
          providers={reasoning}
          model={{ providerId: 'p1', modelId: 'think' }}
          fixed={false}
          disabled={false}
          open
          onOpenChange={() => {}}
          onSelect={() => {}}
          onSelectThinkingLevel={() => {}}
        />
      </I18nextProvider>,
    )
    const slider = screen.getByRole('slider', { name: '思考强度' })
    expect(slider.getAttribute('aria-valuenow')).toBe('2')
    expect(screen.getByText('高').className).toMatch(/text-accent/)
    expect(thinkingIntensityFillPercent('high')).toBe(100)
  })

  it('shows brand, template relay, and custom relay icons on group headers', async () => {
    const relayIcon = 'data:image/png;base64,iVBORw0KGgo='
    const providerIcon = vi.fn(async (source: { icon?: string; baseUrl?: string }) => {
      if (source.baseUrl === 'https://custom-relay.example/v1') return relayIcon
      if (source.baseUrl === 'https://deepseek-relay.example/v1') return relayIcon
      return undefined
    })
    const store = createStore<Record<string, unknown>>(() => ({
      providerPlugins: undefined,
      providerIcon,
    }))
    const mixedProviders: ProviderConfig[] = [
      {
        id: 'ds-official',
        kind: 'openai',
        template: 'deepseek',
        displayName: 'DeepSeek 官方',
        baseUrl: 'https://api.deepseek.com',
        models: [{ id: 'ds-1', ...capabilities }],
      },
      {
        id: 'ds-relay',
        kind: 'openai',
        template: 'deepseek',
        displayName: 'DeepSeek 中转',
        baseUrl: 'https://deepseek-relay.example/v1',
        models: [{ id: 'ds-2', ...capabilities }],
      },
      {
        id: 'custom-relay',
        kind: 'openai',
        displayName: '自建中转',
        baseUrl: 'https://custom-relay.example/v1',
        models: [{ id: 'cr-1', ...capabilities }],
      },
    ]

    render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store as unknown as SessionStore}>
          <ModelPicker
            providers={mixedProviders}
            model={undefined}
            fixed={false}
            disabled={false}
            open
            onOpenChange={() => {}}
            onSelect={() => {}}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    // 官方 DeepSeek 显示 DeepSeek 品牌图标（viewBox 0 0 256 189），不请求远端图标
    const officialHeader = screen.getByText('DeepSeek 官方').parentElement!
    expect(officialHeader.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 256 189')
    expect(providerIcon).not.toHaveBeenCalledWith(
      expect.objectContaining({ baseUrl: 'https://api.deepseek.com' }),
    )

    // 第三方中转与改用中转地址的模板都在分组头显示各自中转图标
    await waitFor(() => {
      expect(
        screen.getByText('DeepSeek 中转').parentElement?.querySelector(`img[src="${relayIcon}"]`),
      ).not.toBeNull()
      expect(
        screen.getByText('自建中转').parentElement?.querySelector(`img[src="${relayIcon}"]`),
      ).not.toBeNull()
    })
  })

  it('shows the current provider or relay icon on the closed trigger button', async () => {
    const relayIcon = 'data:image/png;base64,iVBORw0KGgo='
    const providerIcon = vi.fn(async (source: { baseUrl?: string }) =>
      source.baseUrl === 'https://relay.example/v1' ? relayIcon : undefined,
    )
    const store = createStore<Record<string, unknown>>(() => ({
      providerPlugins: undefined,
      providerIcon,
    }))
    const triggerProviders: ProviderConfig[] = [
      {
        id: 'ds',
        kind: 'openai',
        template: 'deepseek',
        displayName: 'DeepSeek',
        baseUrl: 'https://api.deepseek.com',
        models: [{ id: 'ds-flash', displayName: 'DeepSeek V4.1 Flash', ...capabilities }],
      },
      {
        id: 'relay',
        kind: 'openai',
        displayName: '自建中转',
        baseUrl: 'https://relay.example/v1',
        models: [{ id: 'r-1', displayName: 'Relay Model', ...capabilities }],
      },
    ]

    const { rerender } = render(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store as unknown as SessionStore}>
          <ModelPicker
            providers={triggerProviders}
            model={{ providerId: 'ds', modelId: 'ds-flash' }}
            fixed={false}
            disabled={false}
            open={false}
            onOpenChange={() => {}}
            onSelect={() => {}}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    const dsTrigger = screen.getByRole('button', { name: '模型：DeepSeek · DeepSeek V4.1 Flash' })
    expect(dsTrigger.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 256 189')

    rerender(
      <I18nextProvider i18n={createI18n('zh-CN')}>
        <SessionStoreProvider store={store as unknown as SessionStore}>
          <ModelPicker
            providers={triggerProviders}
            model={{ providerId: 'relay', modelId: 'r-1' }}
            fixed={false}
            disabled={false}
            open={false}
            onOpenChange={() => {}}
            onSelect={() => {}}
          />
        </SessionStoreProvider>
      </I18nextProvider>,
    )

    const relayTrigger = screen.getByRole('button', { name: '模型：自建中转 · Relay Model' })
    await waitFor(() =>
      expect(relayTrigger.querySelector(`img[src="${relayIcon}"]`)).not.toBeNull(),
    )
  })
})
