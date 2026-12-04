// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PROVIDER_TEMPLATES, providerFromTemplate } from '@cairn/core'
import { createI18n } from '@cairn/i18n'
import { RpcError, type ProviderConfig, type Settings, type SettingsPatch } from '@cairn/protocol'
import type { MainApi } from '../api.js'
import { App } from '../App.js'
import { createSessionStore } from '../session-store.js'

afterEach(cleanup)

const cap = {
  contextWindow: 128_000,
  maxOutputTokens: 8_000,
  supportsTools: true,
  supportsParallelToolCalls: true,
  supportsReasoning: false,
}

const deepseek: ProviderConfig = {
  id: 'deepseek',
  kind: 'openai',
  displayName: 'DeepSeek',
  baseUrl: 'https://api.deepseek.com',
  credentialRef: 'deepseek',
  template: 'deepseek',
  compat: { thinkingFormat: 'deepseek' },
  models: [
    { id: 'deepseek-flash', displayName: 'DeepSeek V4.1 Flash', ...cap, supportsReasoning: true },
    { id: 'deepseek-v4-pro', ...cap, contextWindow: 1_000_000 },
  ],
}

const gateway: ProviderConfig = {
  id: 'gw',
  kind: 'anthropic',
  displayName: '公司网关',
  baseUrl: 'https://gw.example.com',
  credentialRef: 'gw',
  models: [{ id: 'claude-x', ...cap, supportsTools: false }],
}

type Handler = (params: never) => unknown

function setup(initial: Partial<Settings> = {}, handlers: Record<string, Handler> = {}) {
  let settings: Settings = { locale: 'zh-CN', providers: [], ...initial }
  const keys = new Map<string, string>(
    (
      [
        ['deepseek', 'sk-0000-3f9a'],
        ['gw', 'short'],
      ] as const
    ).filter(([ref]) => settings.providers.some((p) => p.credentialRef === ref)),
  )
  const updates: SettingsPatch[] = []
  const request = vi.fn(async (method: string, params: never) => {
    if (handlers[method]) return handlers[method](params)
    switch (method) {
      case 'settings.get':
        return settings
      case 'settings.update': {
        const patch = params as SettingsPatch
        updates.push(patch)
        const next: Settings = {
          ...settings,
          ...(patch.providers ? { providers: patch.providers } : {}),
          ...(patch.defaultModel ? { defaultModel: patch.defaultModel } : {}),
        }
        if (patch.defaultModel === null) delete next.defaultModel
        settings = next
        return settings
      }
      case 'credentials.status': {
        const key = keys.get((params as { ref: string }).ref)
        return {
          configured: key !== undefined,
          available: true,
          ...(key && key.length >= 8 ? { last4: key.slice(-4) } : {}),
        }
      }
      case 'credentials.set': {
        const { ref, secret } = params as { ref: string; secret: string }
        keys.set(ref, secret)
        return {}
      }
      case 'settings.shell':
        return { detected: 'pwsh', options: ['auto', 'cmd'] }
      case 'session.list':
        return { sessions: [] }
      case 'project.list':
        return { projects: [] }
      default:
        return {}
    }
  })
  const api = { ready: async () => {}, request, on: () => () => {} } as unknown as MainApi
  render(<App i18n={createI18n('zh-CN')} store={createSessionStore(api)} />)
  return { request, updates, settings: () => settings }
}

const open = async () => {
  await userEvent.click(await screen.findByRole('button', { name: '设置' }))
  const nav = await screen.findByRole('navigation', { name: '设置分类' })
  await userEvent.click(within(nav).getByRole('button', { name: /^模型供应商/ }))
  return screen.findByRole('heading', { name: '模型供应商' })
}

const list = () => screen.getByRole('list', { name: '已配置的供应商' })
const providerButtons = () => within(list()).getAllByRole('listitem')

const catalogGroup = () => screen.getByRole('group', { name: '可接入的服务' })

/** 从主页「可添加」目录点一项。 */
async function addService(name: string | RegExp) {
  await userEvent.click(within(catalogGroup()).getByRole('button', { name }))
  return screen.getByRole('dialog', { name: '新供应商' })
}

/** 页脚「自定义供应商」；可选接口格式。 */
async function addCustomProvider(format: 'Anthropic' | 'OpenAI' | 'Gemini' = 'OpenAI') {
  await userEvent.click(screen.getByRole('button', { name: '自定义供应商' }))
  const card = screen.getByRole('dialog', { name: '新供应商' })
  if (format !== 'OpenAI') {
    const group = within(card).getByRole('radiogroup', { name: '接口格式' })
    await userEvent.click(within(group).getByRole('radio', { name: format }))
  }
  return card
}

async function openPluginsPanel() {
  await userEvent.click(screen.getByRole('button', { name: '插件' }))
}

const pluginsPanel = () => screen.getByLabelText('供应商插件')

async function expandAdvanced(card: HTMLElement) {
  const button = within(card).getByRole('button', { name: /高级/ })
  if (button.getAttribute('aria-expanded') !== 'true') {
    await userEvent.click(button)
  }
}

async function editProvider(name: RegExp) {
  await userEvent.click(within(list()).getByRole('button', { name }))
  return screen.getByRole('dialog', { name: '编辑供应商' })
}

async function editModel(provider: HTMLElement, name: string | RegExp) {
  const label = typeof name === 'string' ? `编辑 ${name}` : new RegExp(`^编辑 ${name.source}$`)
  await userEvent.click(within(provider).getByRole('button', { name: label }))
  return screen.getByRole('dialog', { name: '编辑模型' })
}

describe('ProvidersSettings', () => {
  it('adds the first provider from the service picker with its key', async () => {
    const { request, updates } = setup(
      {},
      { 'provider.test': () => ({ ok: true, latencyMs: 312 }) },
    )
    await open()
    expect(screen.getByText(/还没有配置模型供应商/)).toBeTruthy()

    const card = await addCustomProvider('OpenAI')
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe('')
    expect(within(card).getByText('OpenAI · 通用')).toBeTruthy()
    await userEvent.clear(within(card).getByLabelText('名称'))
    await userEvent.type(within(card).getByLabelText('名称'), 'DeepSeek')
    await userEvent.type(within(card).getByLabelText('Base URL'), 'https://api.deepseek.com')
    await userEvent.click(within(card).getByRole('button', { name: '手动添加' }))
    await userEvent.type(
      within(card).getByLabelText('模型名称，例如 deepseek-chat'),
      'deepseek-flash',
    )
    await userEvent.click(within(card).getByRole('button', { name: '添加' }))
    await userEvent.type(within(card).getByLabelText('API Key'), ' sk-new-key-1234 ')
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    expect(await within(card).findByText(/312 ms/)).toBeTruthy()
    expect(request).toHaveBeenCalledWith(
      'provider.test',
      {
        provider: expect.objectContaining({ id: 'deepseek' }),
        modelId: 'deepseek-flash',
        secret: 'sk-new-key-1234',
      },
      { timeoutMs: 60_000 },
    )

    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({
      providers: [expect.objectContaining({ id: 'deepseek', credentialRef: 'deepseek' })],
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    })
    expect(request).toHaveBeenCalledWith('credentials.set', {
      ref: 'deepseek',
      secret: 'sk-new-key-1234',
    })
    expect(within(list()).getByText('正常')).toBeTruthy()
    const savedCard = await editProvider(/^DeepSeek/)
    expect(await within(savedCard).findByText('••••••••1234')).toBeTruthy()
  }, 15_000)

  it('adds a second provider without replacing the first', async () => {
    const { updates, settings } = setup({ providers: [deepseek] })
    await open()
    const card = await addCustomProvider('OpenAI')
    expect((within(card).getByLabelText('名称') as HTMLInputElement).value).toBe('自定义供应商')
    await userEvent.type(within(card).getByLabelText('Base URL'), 'https://relay.example.com/v1')
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(settings().providers.map((provider) => provider.id)).toEqual(['deepseek', 'custom'])
    expect(providerButtons()).toHaveLength(2)
    expect(within(list()).getByText('自定义供应商')).toBeTruthy()
  })

  it('deletes providers per format and clears only the references they own', async () => {
    const third: ProviderConfig = {
      ...gateway,
      id: 'gw-2',
      displayName: '公司网关 2',
      credentialRef: 'gw-2',
      models: [{ ...gateway.models[0]!, id: 'claude-y' }],
    }
    const { updates } = setup({
      providers: [deepseek, gateway, third],
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    })
    await open()
    expect(providerButtons()).toHaveLength(3)

    const gwRow = providerButtons().find((row) => within(row).queryByText('公司网关'))!
    await userEvent.click(within(gwRow).getByRole('button', { name: '删除' }))
    const firstDialog = await screen.findByRole('dialog', { name: '删除 公司网关？' })
    await userEvent.click(within(firstDialog).getByRole('button', { name: '删除供应商' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toEqual({ providers: [deepseek, third] })
    expect(providerButtons()).toHaveLength(2)

    const dsRow = providerButtons().find((row) => within(row).queryByText('DeepSeek'))!
    await userEvent.click(within(dsRow).getByRole('button', { name: '删除' }))
    const secondDialog = await screen.findByRole('dialog', { name: '删除 DeepSeek？' })
    await userEvent.click(within(secondDialog).getByRole('button', { name: '删除供应商' }))
    await waitFor(() => expect(updates).toHaveLength(2))
    expect(updates[1]).toEqual({ providers: [third], defaultModel: null })
    expect(providerButtons()).toHaveLength(1)
  })

  it('shows a protocol label when two providers share a display name', async () => {
    setup({
      providers: [
        deepseek,
        {
          ...deepseek,
          id: 'deepseek-2',
          displayName: 'DeepSeek',
          template: 'deepseek',
          credentialRef: 'deepseek-2',
        },
      ],
    })
    await open()
    expect(providerButtons()).toHaveLength(2)
    expect(within(providerButtons()[0]!).getByText('OpenAI')).toBeTruthy()
  })

  it('shows when every catalog service is already configured', async () => {
    const configured = PROVIDER_TEMPLATES.map((template) =>
      providerFromTemplate(template, { id: template.id }),
    )
    setup({ providers: configured })
    await open()
    expect(screen.getByText('目录中的服务都已配置。')).toBeTruthy()
    expect(within(catalogGroup()).queryByRole('button')).toBeNull()
  })

  it('shows added and available catalog sections on the main page', async () => {
    setup({ providers: [deepseek] })
    await open()
    expect(screen.getByRole('heading', { name: '已添加' })).toBeTruthy()
    expect(screen.getByRole('heading', { name: '可添加' })).toBeTruthy()
    expect(providerButtons()).toHaveLength(1)
    expect(within(catalogGroup()).getByRole('button', { name: /^Anthropic/ })).toBeTruthy()
    expect(within(catalogGroup()).queryByRole('button', { name: /^DeepSeek/ })).toBeNull()
  })

  it('edits a model, changes the default and replaces the key', async () => {
    const { updates, request } = setup({
      providers: [deepseek],
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    })
    await open()
    const card = await editProvider(/^DeepSeek/)
    const save = within(card).getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)

    expect(
      (within(card).getByRole('switch', { name: '启用 DeepSeek V4.1 Flash' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)
    await userEvent.click(within(card).getByRole('switch', { name: '启用 deepseek-v4-pro' }))
    expect(save.disabled).toBe(false)

    const model = await editModel(card, 'deepseek-v4-pro')
    await userEvent.click(within(model).getByRole('button', { name: '设为默认' }))
    const context = within(model).getByLabelText('上下文长度') as HTMLInputElement
    await userEvent.clear(context)
    await userEvent.type(context, '200000')
    await userEvent.tab()
    await userEvent.click(within(model).getByRole('switch', { name: '支持工具调用' }))
    await userEvent.click(within(model).getByRole('button', { name: '保存' }))

    await userEvent.click(within(card).getByRole('button', { name: '更换' }))
    await userEvent.click(within(card).getByRole('button', { name: '保留原来的' }))
    await userEvent.click(within(card).getByRole('button', { name: '更换' }))
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-replaced-9999')
    await userEvent.click(within(card).getByRole('switch', { name: '启用 DeepSeek V4.1 Flash' }))
    await expandAdvanced(card)
    await userEvent.clear(within(card).getByLabelText('名称'))
    await userEvent.type(within(card).getByLabelText('名称'), 'DS')
    await userEvent.click(save)
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toEqual({
      providers: [
        expect.objectContaining({
          id: 'deepseek',
          displayName: 'DS',
          models: [
            expect.objectContaining({ id: 'deepseek-flash', enabled: false }),
            expect.objectContaining({
              id: 'deepseek-v4-pro',
              contextWindow: 200_000,
              supportsTools: false,
            }),
          ],
        }),
      ],
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-v4-pro' },
    })
    expect(request).toHaveBeenCalledWith('credentials.set', {
      ref: 'deepseek',
      secret: 'sk-replaced-9999',
    })
    expect((within(list()).getByText('DS') as HTMLElement).textContent).toBe('DS')
  })

  it('creates a custom relay from any format and validates the address', async () => {
    setup({ providers: [deepseek] })
    await open()
    const card = await addCustomProvider('Gemini')
    expect(within(card).getByText('Gemini · 通用')).toBeTruthy()
    const url = within(card).getByLabelText('Base URL') as HTMLInputElement
    expect(url.value).toBe('')
    const save = within(card).getByRole('button', { name: '保存' }) as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await userEvent.type(url, 'ftp://x')
    expect(within(card).getByText(/地址需要以 http/)).toBeTruthy()
    await userEvent.clear(url)
    await userEvent.type(url, 'http://127.0.0.1:3425/v1beta')
    expect(save.disabled).toBe(false)

    await userEvent.click(within(card).getByRole('button', { name: /高级/ }))
    expect(within(card).getByText('这种接口格式没有需要调整的兼容参数。')).toBeTruthy()
    await userEvent.click(within(card).getByRole('button', { name: '取消' }))
    const confirm = screen.getByRole('dialog', { name: '放弃未保存的改动？' })
    await userEvent.click(within(confirm).getByRole('button', { name: '放弃改动' }))
    await waitFor(() => expect(screen.queryAllByRole('dialog', { hidden: true })).toHaveLength(0))
  })

  it('labels official compatible vendors by template name, not protocol kind', async () => {
    setup()
    await open()
    const openai = await addService(/^OpenAI/)
    expect(within(openai).getByText('OpenAI · 官方')).toBeTruthy()
    await userEvent.click(within(openai).getByRole('button', { name: '取消' }))
  })

  it('adds an official service with its template prefilled', async () => {
    const { updates, settings } = setup()
    await open()
    const card = await addService(/^DeepSeek/)

    // 已知服务主路径只贴 Key；名称与 Base URL 在高级区
    expect(within(card).queryByLabelText('名称')).toBeNull()
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    expect(within(card).getByLabelText('API Key')).toBeTruthy()
    expect(within(card).getByText('DeepSeek · 官方')).toBeTruthy()
    expect(within(card).getByText('DeepSeek V4.1 Flash')).toBeTruthy()
    expect(within(card).getByText('DeepSeek V4 Pro')).toBeTruthy()
    expect(within(card).queryByText('deepseek-flash')).toBeNull()
    expect(within(card).queryByText('deepseek-v4-pro')).toBeNull()
    await expandAdvanced(card)
    expect((within(card).getByLabelText('名称') as HTMLInputElement).value).toBe('DeepSeek')
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.deepseek.com',
    )

    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({
      providers: [
        expect.objectContaining({
          id: 'deepseek',
          kind: 'openai',
          displayName: 'DeepSeek',
          baseUrl: 'https://api.deepseek.com',
          credentialRef: 'deepseek',
          template: 'deepseek',
          compat: expect.objectContaining({
            thinkingFormat: 'deepseek',
            maxTokensField: 'max_tokens',
          }),
          models: [
            expect.objectContaining({ id: 'deepseek-flash' }),
            expect.objectContaining({ id: 'deepseek-v4-pro' }),
          ],
        }),
      ],
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    })
    expect(settings().providers[0]?.template).toBe('deepseek')
    expect(within(list()).getByText('DeepSeek')).toBeTruthy()
  })

  it('opens the editor from a service row with Enter, without a confirm step', async () => {
    setup()
    await open()
    within(catalogGroup())
      .getByRole('button', { name: /^Anthropic/ })
      .focus()
    await userEvent.keyboard('{Enter}')

    const card = screen.getByRole('dialog', { name: '新供应商' })
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    expect(within(card).getByText('Anthropic · 官方')).toBeTruthy()
    await expandAdvanced(card)
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.anthropic.com',
    )
  })

  it('advances the compatibility parameters for OpenAI relays', async () => {
    const { updates } = setup({ providers: [deepseek] })
    await open()
    const card = await editProvider(/^DeepSeek/)
    await userEvent.click(within(card).getByRole('button', { name: /高级/ }))
    expect((within(card).getByLabelText('思考参数格式') as HTMLSelectElement).value).toBe(
      'deepseek',
    )
    await userEvent.selectOptions(within(card).getByLabelText('思考参数格式'), 'qwen')
    await userEvent.selectOptions(within(card).getByLabelText('输出上限字段'), 'max_tokens')
    const reasoning = within(card).getByRole('radiogroup', { name: '回传推理内容' })
    await userEvent.click(within(reasoning).getByRole('radio', { name: '是' }))
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({
      providers: [
        expect.objectContaining({
          compat: {
            thinkingFormat: 'qwen',
            maxTokensField: 'max_tokens',
            requiresReasoningContentOnAssistantMessages: true,
          },
        }),
      ],
    })
  })

  it('fetches the model list into one list, caches it and falls back to manual adding', async () => {
    let fail = false
    const { request, updates } = setup(
      { providers: [gateway] },
      {
        'provider.models': () =>
          fail
            ? { ok: false, error: { code: 'provider.invalid_response' } }
            : {
                ok: true,
                models: [
                  { id: 'claude-x' },
                  { id: 'claude-y', displayName: 'Claude Y', contextWindow: 200_000 },
                  { id: 'claude-z' },
                  { id: 'claude-w' },
                ],
              },
      },
    )
    await open()
    const card = await editProvider(/^公司网关/)
    await userEvent.click(within(card).getByRole('button', { name: '拉取模型列表' }))
    expect(request).toHaveBeenCalledWith(
      'provider.models',
      {
        provider: expect.objectContaining({ id: 'gw' }),
      },
      { timeoutMs: 60_000 },
    )
    // 拉取到的模型和已配置的模型合并在同一个列表里
    expect(await within(card).findByText('Claude Y')).toBeTruthy()
    expect(within(card).getAllByText('200k').length).toBeGreaterThan(0)
    expect(within(card).getByText('已启用 1 / 4 个模型')).toBeTruthy()
    // 拉取结果立刻保存为缓存，下次打开不用重新拉取
    await waitFor(() => expect(updates.at(-1)?.providers?.[0]?.catalog).toHaveLength(4))
    await userEvent.click(within(card).getByRole('switch', { name: '添加 Claude Y' }))
    expect(within(card).getByText('已启用 2 / 4 个模型')).toBeTruthy()
    await userEvent.click(within(card).getByRole('switch', { name: '添加 claude-z' }))
    await userEvent.click(within(card).getByRole('switch', { name: '添加 claude-w' }))
    expect(within(card).getByText('已启用 4 / 4 个模型')).toBeTruthy()
    const removeModelDialog = await editModel(card, 'claude-w')
    await userEvent.click(within(removeModelDialog).getByRole('button', { name: '删除 claude-w' }))
    expect(within(card).queryByText('claude-w')).toBeNull()
    expect(within(card).getByText('已启用 3 / 3 个模型')).toBeTruthy()

    fail = true
    await userEvent.click(within(card).getByRole('button', { name: '拉取模型列表' }))
    expect((await within(card).findByRole('alert')).textContent).toContain('可以手动添加模型')
    const id = within(card).getByLabelText('模型名称，例如 deepseek-chat')
    const context = within(card).getAllByLabelText('上下文长度')[0] as HTMLInputElement
    expect(context.value).toBe('128000')
    await userEvent.type(id, 'my-model')
    await userEvent.clear(context)
    await userEvent.type(context, '64k000')
    expect(context.value).toBe('64000')
    await userEvent.click(within(card).getByRole('button', { name: '添加' }))
    expect(within(card).getByText('my-model')).toBeTruthy()
  })

  it('shows a cached model list and opens a fetched model by its row', async () => {
    const cached: ProviderConfig = {
      ...gateway,
      catalog: [{ id: 'claude-y', displayName: 'Claude Y', contextWindow: 200_000 }],
    }
    const { request } = setup({ providers: [cached] })
    await open()
    const card = await editProvider(/^公司网关/)
    // 上次拉取的结果直接显示，不用再请求一次
    expect(within(card).getByText('Claude Y')).toBeTruthy()
    expect(request).not.toHaveBeenCalledWith('provider.models', expect.anything())
    expect(within(card).getByText('已启用 1 / 2 个模型')).toBeTruthy()

    const model = await editModel(card, 'Claude Y')
    expect(within(card).getByText('已启用 2 / 2 个模型')).toBeTruthy()
    expect(within(model).getByLabelText('上下文长度')).toBeTruthy()
    // 取消临时加入：不把目录里的模型留在已启用列表里
    await userEvent.click(within(model).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑模型' })).toBeNull())
    expect(within(card).getByText('已启用 1 / 2 个模型')).toBeTruthy()

    const keep = await editModel(card, 'Claude Y')
    await userEvent.click(within(keep).getByRole('button', { name: '保存' }))
    expect(within(card).getByText('已启用 2 / 2 个模型')).toBeTruthy()
  })

  it('tests one model by default and all enabled models only after confirming', async () => {
    const { request } = setup(
      {
        providers: [deepseek],
        defaultModel: { providerId: 'deepseek', modelId: 'deepseek-v4-pro' },
      },
      { 'provider.test': () => ({ ok: true }) },
    )
    await open()
    const card = await editProvider(/^DeepSeek/)
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    let bar = (await within(card).findByRole('status')).textContent ?? ''
    expect(bar).toContain('连接正常')
    expect(bar).toContain('deepseek-v4-pro · 0 ms')
    const tested = () => request.mock.calls.filter(([method]) => method === 'provider.test')
    // 默认只测默认模型
    expect(tested().map(([, params]) => (params as { modelId: string }).modelId)).toEqual([
      'deepseek-v4-pro',
    ])

    await userEvent.click(within(card).getByRole('button', { name: '测试全部 2 个' }))
    const confirm = screen.getByRole('dialog', { name: '测试全部 2 个模型？' })
    expect(within(confirm).getByText(/可能消耗额度/)).toBeTruthy()
    await userEvent.click(within(confirm).getByRole('button', { name: '取消' }))
    expect(tested()).toHaveLength(1)

    await userEvent.click(within(card).getByRole('button', { name: '测试全部 2 个' }))
    await userEvent.click(
      within(screen.getByRole('dialog', { name: '测试全部 2 个模型？' })).getByRole('button', {
        name: '全部测试',
      }),
    )
    await waitFor(() => expect(tested()).toHaveLength(3))
    bar = (await within(card).findByRole('status')).textContent ?? ''
    expect(bar).toContain('2 个模型连接正常')
    expect(bar).toContain('0 ms')
  })

  it('reports a single failed model', async () => {
    setup(
      { providers: [gateway] },
      {
        'provider.test': () => ({
          ok: false,
          latencyMs: 30,
          error: { code: 'provider.network' },
        }),
      },
    )
    await open()
    const card = await editProvider(/^公司网关/)
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    const bar = (await within(card).findByRole('status')).textContent ?? ''
    expect(bar).toContain('连接失败')
    expect(bar).toContain('claude-x')
  })

  it('closes a clean editor with Escape and asks before discarding changes', async () => {
    const { updates } = setup({ providers: [gateway] })
    await open()
    await editProvider(/^公司网关/)
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑供应商' })).toBeNull())
    expect(screen.queryByRole('dialog', { name: '放弃未保存的改动？' })).toBeNull()

    const card = await editProvider(/^公司网关/)
    await userEvent.type(within(card).getByLabelText('名称'), '!')
    await userEvent.keyboard('{Escape}')
    let confirm = screen.getByRole('dialog', { name: '放弃未保存的改动？' })
    expect(within(confirm).getByText('对这个供应商的改动将会丢失。')).toBeTruthy()
    await userEvent.click(within(confirm).getByRole('button', { name: '继续编辑' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '放弃未保存的改动？' })).toBeNull(),
    )
    expect((within(card).getByLabelText('名称') as HTMLInputElement).value).toBe('公司网关!')

    // 只填了 Key 也算改动，关闭按钮同样要确认
    await userEvent.click(within(card).getByRole('button', { name: '更换' }))
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-new')
    await userEvent.click(within(card).getByRole('button', { name: '关闭' }))
    confirm = screen.getByRole('dialog', { name: '放弃未保存的改动？' })
    expect(within(confirm).getByText(/刚填写的 API Key/)).toBeTruthy()
    await userEvent.click(within(confirm).getByRole('button', { name: '放弃改动' }))
    await waitFor(() => expect(screen.queryAllByRole('dialog', { hidden: true })).toHaveLength(0))
    expect(updates).toEqual([])
  })

  it('shows a failed connection test and deletes the provider', async () => {
    const { updates } = setup(
      { providers: [deepseek, gateway] },
      {
        'provider.test': () => ({
          ok: false,
          latencyMs: 80,
          error: { code: 'model.auth_failed', params: { status: 401 } },
        }),
      },
    )
    await open()
    const card = await editProvider(/^DeepSeek/)
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    let bar = (await within(card).findByRole('status')).textContent ?? ''
    expect(bar).toContain('连接失败')
    expect(bar).toContain('deepseek-flash')
    expect(bar).toContain('模型服务拒绝了 Key')
    await userEvent.click(within(card).getByRole('button', { name: '测试全部 2 个' }))
    await userEvent.click(screen.getByRole('button', { name: '全部测试' }))
    await waitFor(async () => {
      bar = (await within(card).findByRole('status')).textContent ?? ''
      expect(bar).toContain('2 / 2 个模型连接失败')
    })
    await userEvent.click(within(card).getByRole('button', { name: '取消' }))
    expect(within(list()).getByText('连接失败')).toBeTruthy()
    const reopened = await editProvider(/^DeepSeek/)
    await expandAdvanced(reopened)
    await userEvent.type(within(reopened).getByLabelText('名称'), '!')
    expect(within(reopened).getByText('还没有测试连接。')).toBeTruthy()

    await userEvent.click(within(reopened).getByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('dialog', { name: '删除 DeepSeek？' })
    await userEvent.click(within(dialog).getByRole('button', { name: '删除供应商' }))
    await waitFor(() => expect(updates).toEqual([{ providers: [gateway] }]))
    expect(screen.queryByRole('dialog', { name: '编辑供应商' })).toBeNull()
  })

  it('handles an empty provider and missing model list', async () => {
    const empty: ProviderConfig = {
      id: 'empty',
      kind: 'openai',
      displayName: 'Empty',
      baseUrl: 'https://empty.example.com',
      models: [],
    }
    setup(
      { providers: [deepseek, empty] },
      { 'provider.models': () => undefined, 'provider.test': () => ({ ok: true, latencyMs: 5 }) },
    )
    await open()
    const card = await editProvider(/^Empty/)
    expect(within(card).getByText(/还没有模型/)).toBeTruthy()
    expect(
      (within(card).getByRole('button', { name: '测试连接' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await userEvent.click(within(card).getByRole('button', { name: '拉取模型列表' }))
    expect(within(card).queryByRole('list', { name: '拉取到的模型' })).toBeNull()
    await userEvent.click(within(card).getByRole('button', { name: /高级/ }))
    await userEvent.selectOptions(within(card).getByLabelText('思考参数格式'), 'qwen')
    expect((within(card).getByLabelText('思考参数格式') as HTMLSelectElement).value).toBe('qwen')
  })

  it('shows a missing URL, filters models and applies a compatibility preset', async () => {
    const noUrl: ProviderConfig = {
      id: 'nourl',
      kind: 'openai',
      displayName: 'No URL',
      baseUrl: '',
      models: [{ id: 'local-model', ...cap }],
    }
    setup({ providers: [deepseek, noUrl] })
    await open()
    expect(within(list()).getByText('未填写地址')).toBeTruthy()

    let card = await editProvider(/^No URL/)
    const search = within(card).getByLabelText('搜索模型')
    await userEvent.type(search, 'not-here')
    expect(within(card).getByText('没有匹配的模型。')).toBeTruthy()
    await userEvent.clear(search)
    expect(within(card).getAllByText('local-model').length).toBeGreaterThan(0)
    await userEvent.click(within(card).getByRole('button', { name: '取消' }))

    card = await editProvider(/^DeepSeek/)
    await userEvent.click(within(card).getByRole('button', { name: /高级/ }))
    const preset = within(card).getByLabelText('兼容服务（可选）') as HTMLSelectElement
    await userEvent.selectOptions(preset, 'openai')
    expect(preset.value).toBe('openai')
  })

  it('closes dialogs with Escape and edits model names and capabilities', async () => {
    setup({ providers: [deepseek, gateway] })
    await open()
    await userEvent.click(screen.getByRole('button', { name: '自定义供应商' }))
    expect(screen.getByRole('dialog', { name: '新供应商' })).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新供应商' })).toBeNull())

    const card = await editProvider(/^DeepSeek/)
    const model = await editModel(card, 'deepseek-v4-pro')
    await userEvent.type(within(model).getByLabelText('显示名称'), 'Pro')
    await userEvent.click(within(model).getByRole('switch', { name: '并行工具调用' }))
    await userEvent.click(within(model).getByRole('switch', { name: '支持思考' }))
    const context = within(model).getByLabelText('上下文长度') as HTMLInputElement
    await userEvent.clear(context)
    await userEvent.type(context, '0{Enter}')
    expect(context.value).toBe('1000000')
    await userEvent.clear(context)
    await userEvent.type(context, '200000{Enter}')
    expect(context.value).toBe('200000')
    await userEvent.click(within(model).getByRole('button', { name: '保存' }))
    expect(within(card).getAllByText('Pro').length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('button', { name: '取消' }))
    await userEvent.click(screen.getByRole('button', { name: '放弃改动' }))
    const gatewayCard = await editProvider(/^公司网关/)
    await userEvent.click(within(gatewayCard).getByRole('button', { name: '手动添加' }))
    await userEvent.type(
      within(gatewayCard).getByLabelText('模型名称，例如 deepseek-chat'),
      'manual-by-enter',
    )
    await userEvent.click(within(gatewayCard).getByRole('button', { name: '添加' }))
    expect(within(gatewayCard).getByText('manual-by-enter')).toBeTruthy()
  })

  it('rejects a context window below 256 in model edit and manual add', async () => {
    const { updates } = setup({ providers: [deepseek, gateway] })
    await open()
    const card = await editProvider(/^DeepSeek/)
    const model = await editModel(card, 'deepseek-v4-pro')
    const context = within(model).getByLabelText('上下文长度') as HTMLInputElement
    await userEvent.clear(context)
    await userEvent.type(context, '255{Enter}')
    expect(context.value).toBe('1000000')
    await userEvent.clear(context)
    await userEvent.type(context, '256{Enter}')
    expect(context.value).toBe('256')
    await userEvent.click(within(model).getByRole('button', { name: '保存' }))
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates.length).toBeGreaterThan(0))
    const saved = updates.at(-1)?.providers?.find((p) => p.id === 'deepseek')
    expect(saved?.models.find((m) => m.id === 'deepseek-v4-pro')?.contextWindow).toBe(256)

    const gatewayCard = await editProvider(/^公司网关/)
    await userEvent.click(within(gatewayCard).getByRole('button', { name: '手动添加' }))
    const id = within(gatewayCard).getByLabelText('模型名称，例如 deepseek-chat')
    const manualContext = within(gatewayCard).getAllByLabelText('上下文长度')[0] as HTMLInputElement
    await userEvent.type(id, 'tiny-model')
    await userEvent.clear(manualContext)
    await userEvent.type(manualContext, '255')
    expect(
      (within(gatewayCard).getByRole('button', { name: '添加' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    await userEvent.clear(manualContext)
    await userEvent.type(manualContext, '256')
    await userEvent.click(within(gatewayCard).getByRole('button', { name: '添加' }))
    expect(within(gatewayCard).getByText('tiny-model')).toBeTruthy()
  }, 15_000)

  it('picks a thinking level for models that support reasoning', async () => {
    const { updates } = setup({ providers: [deepseek, gateway] })
    await open()
    const card = await editProvider(/^DeepSeek/)
    const model = await editModel(card, 'deepseek-v4-pro')
    // 不支持思考的模型没有档位可选
    expect(within(model).queryByRole('radiogroup', { name: '思考强度' })).toBeNull()

    await userEvent.click(within(model).getByRole('switch', { name: '支持思考' }))
    const group = within(model).getByRole('radiogroup', { name: '思考强度' })
    expect(within(group).getByRole('radio', { name: '高' }).getAttribute('aria-checked')).toBe(
      'true',
    )
    await userEvent.click(within(group).getByRole('radio', { name: '中' }))
    expect(within(group).getByRole('radio', { name: '中' }).getAttribute('aria-checked')).toBe(
      'true',
    )

    await userEvent.click(within(model).getByRole('button', { name: '保存' }))
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates.length).toBeGreaterThan(0))
    const saved = updates.at(-1)?.providers?.find((p) => p.id === 'deepseek')
    expect(saved?.models.find((m) => m.id === 'deepseek-v4-pro')).toMatchObject({
      supportsReasoning: true,
      thinkingLevel: 'medium',
    })
  })

  it('edits a model in a dedicated dialog and discards dirty model changes', async () => {
    setup({
      providers: [deepseek],
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
    })
    await open()
    const card = await editProvider(/^DeepSeek/)
    expect(within(card).getByRole('region', { name: '接入' })).toBeTruthy()
    expect(within(card).getByRole('heading', { name: '模型' })).toBeTruthy()
    expect(within(card).getByText('已启用 2 / 2 个模型')).toBeTruthy()
    const flashEdit = within(card).getByRole('button', { name: '编辑 DeepSeek V4.1 Flash' })
    expect(flashEdit).toBeTruthy()
    // 单行卡片：编辑是纯图标，可见「编辑」文案已去掉；有显示名时不另起一行写型号 ID。
    expect(flashEdit.textContent?.trim()).toBe('')
    expect(within(card).getByText('DeepSeek V4.1 Flash')).toBeTruthy()
    expect(within(card).queryByText('deepseek-flash')).toBeNull()
    expect(within(card).getByText('deepseek-v4-pro')).toBeTruthy()

    await userEvent.click(within(card).getByRole('switch', { name: '启用 deepseek-v4-pro' }))
    expect(within(card).getByText('已启用 1 / 2 个模型')).toBeTruthy()
    await userEvent.click(within(card).getByRole('switch', { name: '启用 deepseek-v4-pro' }))
    expect(within(card).getByText('已启用 2 / 2 个模型')).toBeTruthy()

    const model = await editModel(card, 'deepseek-v4-pro')
    await userEvent.type(within(model).getByLabelText('显示名称'), 'Pro Card')
    await userEvent.click(within(model).getByRole('button', { name: '取消' }))
    const discard = screen.getByRole('dialog', { name: '放弃模型改动？' })
    await userEvent.click(within(discard).getByRole('button', { name: '继续编辑' }))
    expect(within(model).getByLabelText('显示名称')).toBeTruthy()
    await userEvent.click(within(model).getByRole('button', { name: '取消' }))
    await userEvent.click(
      within(screen.getByRole('dialog', { name: '放弃模型改动？' })).getByRole('button', {
        name: '放弃改动',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑模型' })).toBeNull())
    expect(within(card).queryByText('Pro Card')).toBeNull()

    const again = await editModel(card, 'deepseek-v4-pro')
    await userEvent.type(within(again).getByLabelText('显示名称'), 'Pro Card')
    await userEvent.click(within(again).getByRole('button', { name: '保存' }))
    expect(within(card).getByText('Pro Card')).toBeTruthy()
    expect(within(card).queryByText('deepseek-v4-pro')).toBeNull()
    expect(within(card).getByText('Pro Card').getAttribute('title')).toBe('deepseek-v4-pro')

    // 干净关闭不提示；把停用的模型设为默认时会重新启用
    const clean = await editModel(card, 'Pro Card')
    await userEvent.click(within(clean).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑模型' })).toBeNull())

    await userEvent.click(within(card).getByRole('switch', { name: '启用 Pro Card' }))
    const promote = await editModel(card, 'Pro Card')
    await userEvent.click(within(promote).getByRole('button', { name: '设为默认' }))
    await userEvent.click(within(promote).getByRole('button', { name: '保存' }))
    expect(
      (within(card).getByRole('switch', { name: '启用 Pro Card' }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })

  it('shows a no-tools hint on model cards that disallow tool calls', async () => {
    setup({ providers: [gateway] })
    await open()
    const card = await editProvider(/^公司网关/)
    expect(within(card).getByText('不支持工具')).toBeTruthy()
    await editModel(card, 'claude-x')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '编辑模型' })).toBeNull())
    expect(screen.getByRole('dialog', { name: '编辑供应商' })).toBeTruthy()
  })

  it('keeps the key input enabled and describes local app data storage (ADR-0051)', async () => {
    setup(
      { providers: [deepseek] },
      { 'credentials.status': () => ({ configured: false, available: true }) },
    )
    await open()
    const card = await editProvider(/^DeepSeek/)
    const key = (await within(card).findByLabelText('API Key')) as HTMLInputElement
    expect(key.disabled).toBe(false)
    expect(within(card).getByText('保存时写入本机应用数据目录。')).toBeTruthy()
  })

  it('still shows a fallback hint if a client reports unavailable', async () => {
    setup(
      { providers: [deepseek] },
      {
        'credentials.status': () => ({
          configured: false,
          available: false,
          reason: 'system-encryption-unavailable',
        }),
      },
    )
    await open()
    const card = await editProvider(/^DeepSeek/)
    await waitFor(() => expect(within(card).getByText('无法在本机保存 Key。')).toBeTruthy())
  })

  it('keeps the editor open when saving fails and when the key status is missing', async () => {
    setup(
      { providers: [deepseek] },
      {
        'settings.update': () => undefined,
        'credentials.status': () => undefined,
      },
    )
    await open()
    const card = await editProvider(/^DeepSeek/)
    await expandAdvanced(card)
    await userEvent.type(within(card).getByLabelText('名称'), '!')
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: '编辑供应商' })).toBeTruthy())
    expect(within(card).getByLabelText('API Key')).toBeTruthy()
  })

  it('adds a catalog service by pasting only the key (ADR-0050)', async () => {
    const { request, updates } = setup(
      {},
      {
        'provider.models': () => ({
          ok: true,
          models: [{ id: 'moonshot-v1-8k' }, { id: 'kimi-k3' }, { id: 'kimi-k2.5' }],
        }),
      },
    )
    await open()
    expect(within(document.body).getByRole('heading', { name: '模型厂商' })).toBeTruthy()
    expect(within(document.body).getByRole('heading', { name: '聚合平台与中转' })).toBeTruthy()
    expect(within(document.body).getByRole('heading', { name: '本机运行' })).toBeTruthy()
    await userEvent.click(within(catalogGroup()).getByRole('button', { name: /^Kimi/ }))
    const card = screen.getByRole('dialog', { name: '新供应商' })

    // 已知服务主路径只贴 Key；区域仍在主表，Base URL 在高级区
    expect(within(card).queryByLabelText('名称')).toBeNull()
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    expect(within(card).getByRole('radiogroup', { name: '区域' })).toBeTruthy()
    expect(within(card).getByText('Kimi · 官方')).toBeTruthy()
    const key = within(card).getByLabelText('API Key')
    await waitFor(() => expect(document.activeElement).toBe(key))
    expect(within(card).getByText('填入 API Key 后会自动拉取模型列表。')).toBeTruthy()
    await expandAdvanced(card)
    // 中文界面默认中国大陆站，申请 Key 的链接跟着接入点
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.moonshot.cn/v1',
    )
    expect(
      within(card)
        .getByRole('link', { name: /获取 API Key/ })
        .getAttribute('href'),
    ).toBe('https://platform.moonshot.cn/console/api-keys')

    await userEvent.type(key, 'sk-kimi-key-0001')
    // 停止输入后自动拉取，并启用建议的模型
    expect(
      await within(card).findByRole('switch', { name: '启用 kimi-k3' }, { timeout: 3000 }),
    ).toBeTruthy()
    expect(within(card).getByRole('switch', { name: '启用 kimi-k2.5' })).toBeTruthy()
    expect(within(card).getByRole('switch', { name: '添加 moonshot-v1-8k' })).toBeTruthy()
    expect(request.mock.calls.filter(([method]) => method === 'provider.models')).toHaveLength(1)
    expect(request).toHaveBeenCalledWith(
      'provider.models',
      {
        provider: expect.objectContaining({ baseUrl: 'https://api.moonshot.cn/v1' }),
        secret: 'sk-kimi-key-0001',
      },
      { timeoutMs: 60_000 },
    )

    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({
      providers: [
        expect.objectContaining({
          id: 'moonshot',
          kind: 'openai',
          displayName: 'Kimi',
          baseUrl: 'https://api.moonshot.cn/v1',
          credentialRef: 'moonshot',
          template: 'moonshot',
          compat: expect.objectContaining({ maxTokensField: 'max_tokens' }),
          models: [
            expect.objectContaining({ id: 'kimi-k3', contextWindow: 262_144 }),
            expect.objectContaining({ id: 'kimi-k2.5' }),
          ],
        }),
      ],
      defaultModel: { providerId: 'moonshot', modelId: 'kimi-k3' },
    })
    // Key 先于设置写入
    const methods = request.mock.calls.map(([method]) => method)
    expect(methods.indexOf('credentials.set')).toBeLessThan(methods.indexOf('settings.update'))
  })

  it('switches a service between its global and China endpoints', async () => {
    setup()
    await open()
    const card = await addService(/^Qwen/)
    // 区域仍在主表；Base URL 在高级区
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    const regions = within(card).getByRole('radiogroup', { name: '区域' })
    await expandAdvanced(card)
    const url = within(card).getByLabelText('Base URL') as HTMLInputElement
    expect(url.value).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1')
    await userEvent.click(within(regions).getByRole('radio', { name: '国际' }))
    expect(url.value).toBe('https://dashscope-intl.aliyuncs.com/compatible-mode/v1')
    expect(
      within(card)
        .getByRole('link', { name: /获取 API Key/ })
        .getAttribute('href'),
    ).toBe('https://modelstudio.console.alibabacloud.com/?tab=playground#/api-key')
    expect(within(card).getByText('Qwen · 官方')).toBeTruthy()
    // 手改地址后不属于任何接入点，来源变为第三方中转；厂商名仍是模板名
    await userEvent.clear(url)
    await userEvent.type(url, 'https://proxy.example.com/v1')
    expect(within(regions).queryByRole('radio', { checked: true })).toBeNull()
    expect(within(card).getByText('Qwen · 第三方中转')).toBeTruthy()
  })

  it('adds a local server without a key and enables its installed models', async () => {
    const { request, updates } = setup(
      {},
      {
        'provider.models': () => ({ ok: true, models: [{ id: 'qwen3:8b' }, { id: 'llama4' }] }),
      },
    )
    await open()
    const tile = within(catalogGroup()).getByRole('button', { name: /^Ollama/ })
    expect(within(tile).getByText('免 Key')).toBeTruthy()
    await userEvent.click(tile)
    const card = screen.getByRole('dialog', { name: '新供应商' })
    expect(within(card).getByText(/本机服务通常不需要 Key/)).toBeTruthy()
    expect(await within(card).findByRole('switch', { name: '启用 qwen3:8b' })).toBeTruthy()
    expect(within(card).getByRole('switch', { name: '启用 llama4' })).toBeTruthy()
    expect(request).toHaveBeenCalledWith(
      'provider.models',
      {
        provider: expect.objectContaining({ baseUrl: 'http://localhost:11434/v1' }),
      },
      { timeoutMs: 60_000 },
    )
    // 只有自动拉取，没有用户改动：直接关闭不用确认
    await userEvent.click(within(card).getByRole('button', { name: '关闭' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '新供应商' })).toBeNull())

    const again = await addService(/^Ollama/)
    await within(again).findByRole('switch', { name: '启用 qwen3:8b' })
    await userEvent.click(within(again).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    const saved = updates[0]!.providers![0]!
    expect(saved).toMatchObject({ id: 'ollama', template: 'ollama' })
    expect(saved).not.toHaveProperty('credentialRef')
    expect(request).not.toHaveBeenCalledWith('credentials.set', expect.anything())
    expect(within(list()).queryByText('未保存 Key')).toBeNull()
  })

  it('searches the catalog on the main page', async () => {
    setup()
    await open()
    const group = catalogGroup()
    const search = screen.getByLabelText('搜索服务')
    await userEvent.type(search, 'silicon')
    expect(within(group).getByRole('button', { name: /^SiliconFlow/ })).toBeTruthy()
    expect(within(group).queryByRole('button', { name: /^DeepSeek/ })).toBeNull()
    await userEvent.clear(search)
    await userEvent.type(search, 'openrouter.ai')
    expect(within(group).getByRole('button', { name: /^OpenRouter/ })).toBeTruthy()
    await userEvent.clear(search)
    await userEvent.type(search, 'no-such-service')
    expect(screen.getByText(/没有匹配的服务/)).toBeTruthy()
    expect(within(group).queryByRole('button', { name: /^OpenRouter/ })).toBeNull()
    await userEvent.clear(search)
    expect(screen.getByRole('button', { name: '自定义供应商' })).toBeTruthy()
  })

  it('opens a catalog tile in key-only mode', async () => {
    setup()
    await open()
    const card = await addService(/^DeepSeek/)
    expect(within(card).getByText('DeepSeek · 官方')).toBeTruthy()
    expect(within(card).queryByLabelText('名称')).toBeNull()
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    expect(within(card).getByLabelText('API Key')).toBeTruthy()
  })

  it('lets custom providers pick the interface format on the form', async () => {
    setup()
    await open()
    const card = await addCustomProvider('OpenAI')
    const kind = within(card).getByRole('radiogroup', { name: '接口格式' })
    await userEvent.click(within(kind).getByRole('radio', { name: 'Gemini' }))
    expect(within(card).getByText('Gemini · 通用')).toBeTruthy()
    await userEvent.click(within(kind).getByRole('radio', { name: 'Anthropic' }))
    expect(within(card).getByText('Anthropic · 通用')).toBeTruthy()
  })

  it('opens the custom protocol form from a protocol icon with name and Base URL', async () => {
    setup()
    await open()
    const card = await addCustomProvider('Anthropic')
    expect(within(card).getByText('Anthropic · 通用')).toBeTruthy()
    expect((within(card).getByLabelText('名称') as HTMLInputElement).value).toBe('自定义供应商')
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe('')
    expect(within(card).getByPlaceholderText('https://')).toBeTruthy()
    expect(within(card).getByText(/一般以|不需要带|包含版本路径/)).toBeTruthy()
    expect(within(card).getByText('填入 API Key 后会自动拉取模型列表。')).toBeTruthy()
  })

  it('does not save the provider when the key cannot be saved', async () => {
    const { updates } = setup(
      {},
      {
        'credentials.set': () => {
          throw new Error('keychain locked')
        },
      },
    )
    await open()
    const card = await addService(/^DeepSeek/)
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-deepseek-0001')
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    expect((await within(card).findByRole('alert')).textContent).toBe(
      'Key 没有保存成功，所以没有改动任何设置。',
    )
    expect(updates).toEqual([])
    expect(screen.getByRole('dialog', { name: '新供应商' })).toBeTruthy()
  })

  it('rolls back a new key when the settings cannot be saved', async () => {
    const { request } = setup({}, { 'settings.update': () => undefined })
    await open()
    const card = await addService(/^DeepSeek/)
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-deepseek-0001')
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    expect((await within(card).findByRole('alert')).textContent).toBe(
      '供应商没有保存成功，没有改动任何设置。',
    )
    expect(request).toHaveBeenCalledWith('credentials.set', {
      ref: 'deepseek',
      secret: 'sk-deepseek-0001',
    })
    expect(request).toHaveBeenCalledWith('credentials.delete', { ref: 'deepseek' })
  })

  it('explains that a replaced key stays when the settings cannot be saved', async () => {
    const { request } = setup({ providers: [deepseek] }, { 'settings.update': () => undefined })
    await open()
    const card = await editProvider(/^DeepSeek/)
    await userEvent.click(await within(card).findByRole('button', { name: '更换' }))
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-replaced-0002')
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    expect((await within(card).findByRole('alert')).textContent).toContain(
      '新的 Key 已经替换了原来的 Key',
    )
    expect(request).not.toHaveBeenCalledWith('credentials.delete', expect.anything())
  })

  it('lists plugin services in the catalog and adds one', async () => {
    const plugin = {
      id: 'acme',
      name: 'Acme Cloud',
      version: '1.2.0',
      templates: [
        {
          id: 'acme.gateway',
          kind: 'openai',
          category: 'relay',
          displayName: 'Acme Gateway',
          baseUrl: 'https://api.acme.example/v1',
          requiresKey: true,
          keysUrl: 'https://acme.example/keys',
          compat: { maxTokensField: 'max_tokens' },
          models: [{ id: 'acme-large', ...cap }],
          modelDefaults: cap,
          pluginId: 'acme',
        },
      ],
    }
    const { updates } = setup(
      {},
      { 'providerPlugin.list': () => ({ plugins: [plugin], skipped: [] }) },
    )
    await open()
    await openPluginsPanel()
    const tile = within(catalogGroup()).getByRole('button', { name: /^Acme Gateway/ })
    expect(within(tile).getByText('插件')).toBeTruthy()
    const installed = within(pluginsPanel()).getByRole('list', { name: '已安装的插件' })
    expect(within(installed).getByText('Acme Cloud')).toBeTruthy()
    expect(within(installed).getByText('v1.2.0')).toBeTruthy()
    await userEvent.click(tile)
    const card = screen.getByRole('dialog', { name: '新供应商' })
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    await expandAdvanced(card)
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.acme.example/v1',
    )
    expect(
      within(card)
        .getByRole('link', { name: /获取 API Key/ })
        .getAttribute('href'),
    ).toBe('https://acme.example/keys')
    expect(within(card).getByText('Acme Gateway · 官方')).toBeTruthy()
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-acme-0001')
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]!.providers![0]).toMatchObject({
      id: 'acme.gateway',
      template: 'acme.gateway',
      credentialRef: 'acme.gateway',
      compat: { maxTokensField: 'max_tokens' },
      models: [expect.objectContaining({ id: 'acme-large' })],
    })
  })

  it('installs a provider plugin after previewing it, and removes it', async () => {
    const plugin = {
      id: 'acme',
      name: 'Acme Cloud',
      templates: [
        {
          id: 'acme.gateway',
          kind: 'openai',
          category: 'relay',
          displayName: 'Acme Gateway',
          baseUrl: 'https://api.acme.example/v1',
          requiresKey: true,
          models: [],
          modelDefaults: cap,
          pluginId: 'acme',
        },
      ],
    }
    let installed = false
    let invalid = true
    const { request } = setup(
      {},
      {
        'providerPlugin.list': () => ({
          plugins: installed ? [plugin] : [],
          skipped: [{ file: 'broken.json', code: 'providers.plugin.invalid' }],
        }),
        'providerPlugin.pick': () => ({ path: '/downloads/acme.json' }),
        'providerPlugin.install': (params: never) => {
          const { confirm } = params as { confirm?: boolean }
          if (invalid) throw new RpcError('providers.plugin.unsupported_version')
          if (confirm) installed = true
          return { installed: confirm === true, replaces: false, plugin }
        },
        'providerPlugin.remove': () => {
          installed = false
          return {}
        },
      },
    )
    await open()
    await openPluginsPanel()
    const panel = pluginsPanel()
    expect(within(panel).getByText(/broken\.json 未能加载/)).toBeTruthy()

    await userEvent.click(within(panel).getByRole('button', { name: '从文件安装…' }))
    expect((await within(panel).findByRole('alert')).textContent).toContain(
      '这个插件需要更新版本的 Cairn',
    )

    invalid = false
    await userEvent.click(within(panel).getByRole('button', { name: '从文件安装…' }))
    let preview = await screen.findByRole('dialog', { name: '安装 Acme Cloud？' })
    await userEvent.click(within(preview).getByRole('button', { name: '取消' }))
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '安装 Acme Cloud？' })).toBeNull(),
    )
    expect(request).not.toHaveBeenCalledWith(
      'providerPlugin.install',
      expect.objectContaining({ confirm: true }),
    )

    await userEvent.click(within(panel).getByRole('button', { name: '从文件安装…' }))
    preview = await screen.findByRole('dialog', { name: '安装 Acme Cloud？' })
    expect(within(preview).getByText('https://api.acme.example/v1')).toBeTruthy()
    expect(within(preview).getByText(/请只安装你信任的插件/)).toBeTruthy()
    expect(request).toHaveBeenCalledWith('providerPlugin.install', { path: '/downloads/acme.json' })
    await userEvent.click(within(preview).getByRole('button', { name: '安装' }))
    expect(request).toHaveBeenCalledWith('providerPlugin.install', {
      path: '/downloads/acme.json',
      confirm: true,
    })
    expect(
      await within(catalogGroup()).findByRole('button', { name: /^Acme Gateway/ }),
    ).toBeTruthy()

    await userEvent.click(within(panel).getByRole('button', { name: '卸载 Acme Cloud' }))
    const confirm = screen.getByRole('dialog', { name: '卸载 Acme Cloud？' })
    expect(within(confirm).getByText(/仍可使用/)).toBeTruthy()
    await userEvent.click(within(confirm).getByRole('button', { name: '卸载插件' }))
    expect(request).toHaveBeenCalledWith('providerPlugin.remove', { id: 'acme' })
    await waitFor(() =>
      expect(within(catalogGroup()).queryByRole('button', { name: /^Acme Gateway/ })).toBeNull(),
    )
  })

  it('handles a cancelled pick, a replaced plugin and a failed install', async () => {
    const plugin = {
      id: 'acme',
      name: 'Acme Cloud',
      description: 'Hosted gateway',
      templates: [
        {
          id: 'acme.gateway',
          kind: 'openai',
          category: 'relay',
          displayName: 'Acme Gateway',
          baseUrl: 'https://api.acme.example/v1',
          requiresKey: true,
          models: [],
          modelDefaults: cap,
          pluginId: 'acme',
        },
        {
          id: 'orphan.svc',
          kind: 'openai',
          category: 'relay',
          displayName: 'Orphan Service',
          baseUrl: 'https://orphan.example/v1',
          requiresKey: true,
          models: [],
          modelDefaults: cap,
          pluginId: 'orphan',
        },
      ],
    }
    const picked: { path?: string } = {}
    const { request } = setup(
      {},
      {
        'providerPlugin.list': () => ({ plugins: [plugin], skipped: [] }),
        'providerPlugin.pick': () => ({ ...picked }),
        'providerPlugin.install': (params: never) => {
          if ((params as { confirm?: boolean }).confirm)
            throw new RpcError('providers.plugin.too_large')
          return { installed: false, replaces: true, plugin }
        },
      },
    )
    await open()
    await openPluginsPanel()
    const panel = pluginsPanel()
    expect(within(panel).getByText(/Hosted gateway/)).toBeTruthy()
    expect(within(catalogGroup()).getByRole('button', { name: /^Orphan Service/ })).toBeTruthy()

    await userEvent.click(within(panel).getByRole('button', { name: '从文件安装…' }))
    expect(request).not.toHaveBeenCalledWith('providerPlugin.install', expect.anything())

    picked.path = '/downloads/acme.json'
    await userEvent.click(within(panel).getByRole('button', { name: '从文件安装…' }))
    const preview = await screen.findByRole('dialog', { name: '安装 Acme Cloud？' })
    expect(within(preview).getByText(/安装后会被替换/)).toBeTruthy()
    await userEvent.click(within(preview).getByRole('button', { name: '安装' }))
    expect((await within(panel).findByRole('alert')).textContent).toContain('插件文件太大')
    expect(screen.queryByRole('dialog', { name: '安装 Acme Cloud？' })).toBeNull()
  })

  it('browses the official catalog, previews every address and installs the previewed plugin', async () => {
    const gateway = {
      id: 'acme.gateway',
      kind: 'openai',
      category: 'relay',
      displayName: 'Acme Gateway',
      baseUrl: 'https://api.acme.example/v1',
      regions: [
        { id: 'global', baseUrl: 'https://api.acme.example/v1' },
        { id: 'cn', baseUrl: 'https://api.acme.example.cn/v1' },
      ],
      requiresKey: true,
      models: [],
      modelDefaults: cap,
      pluginId: 'acme',
    }
    const acme = {
      id: 'acme',
      name: 'Acme Cloud',
      author: 'Cairn',
      homepage: 'https://acme.example',
      origin: 'official',
      version: '1.1.0',
      templates: [gateway],
    }
    let reachable = false
    let installed: (typeof acme)[] = [{ ...acme, origin: 'local', version: '1.0.0' }]
    const { request } = setup(
      {},
      {
        'providerPlugin.list': () => ({ plugins: installed, skipped: [] }),
        'providerCatalog.list': () => {
          if (!reachable) {
            throw new RpcError('providers.catalog.unreachable', { bothFailed: true })
          }
          return {
            source: 'https://gitee.com/qin18502331997/cairn-provider-plugins',
            origin: 'gitee',
            pinned: false,
            fallbackFrom: 'github',
            plugins: [
              {
                id: 'acme',
                name: 'Acme Cloud',
                author: 'Cairn',
                source: 'official',
                version: '1.1.0',
                description: 'Hosted gateway',
                homepage: 'https://acme.example',
              },
              {
                id: 'beta',
                name: 'Beta Relay',
                author: 'Beta Labs',
                source: 'third-party',
                homepage: 'https://beta.example/relay',
              },
            ],
          }
        },
        'providerCatalog.preview': (params: never) => {
          if ((params as { id: string }).id === 'beta') {
            throw new RpcError('providers.catalog.changed')
          }
          return { replaces: true, sha256: 'a'.repeat(64), plugin: acme }
        },
        'providerCatalog.install': () => {
          installed = [acme]
          return { installed: true, replaces: true, plugin: acme }
        },
      },
    )
    await open()
    await openPluginsPanel()
    const panel = pluginsPanel()
    await userEvent.click(within(panel).getByRole('button', { name: '官方目录' }))
    const catalog = await screen.findByRole('dialog', { name: '官方供应商插件' })
    // 目录不可达：就地说明，内置服务仍可添加
    expect((await within(catalog).findByRole('alert')).textContent).toContain(
      '官方目录暂时无法加载。GitHub 与 Gitee 都不可达。',
    )
    expect(within(catalog).getByRole('link').getAttribute('href')).toBe(
      'https://github.com/960602906/cairn-provider-plugins',
    )

    reachable = true
    await userEvent.click(within(catalog).getByRole('button', { name: '重试' }))
    expect(within(catalog).getByText(/GitHub 暂不可达/)).toBeTruthy()
    const marketSearch = within(catalog).getByRole('searchbox', { name: '搜索插件' })
    await userEvent.type(marketSearch, 'hosted')
    expect(within(catalog).queryByText('Beta Relay')).toBeNull()
    await userEvent.clear(marketSearch)
    await userEvent.type(marketSearch, 'beta')
    expect(within(catalog).getByText('Beta Relay')).toBeTruthy()
    expect(within(catalog).queryByText('Acme Cloud')).toBeNull()
    await userEvent.clear(marketSearch)

    // 按官方与第三方分组；作者与网站显示在每一行，网站是可点击的文字链接
    const official = await within(catalog).findByRole('region', { name: '官方插件' })
    const thirdParty = within(catalog).getByRole('region', { name: '第三方插件' })
    const officialRow = within(official).getByRole('listitem')
    expect(within(officialRow).getByText('可更新')).toBeTruthy()
    expect(within(officialRow).getByText('官方')).toBeTruthy()
    expect(within(officialRow).getByText('作者：Cairn')).toBeTruthy()
    expect(within(officialRow).getByText('Hosted gateway')).toBeTruthy()
    expect(
      within(officialRow)
        .getByRole('link', { name: /acme\.example/ })
        .getAttribute('href'),
    ).toBe('https://acme.example')
    const thirdRow = within(thirdParty).getByRole('listitem')
    expect(within(thirdRow).getByText('作者：Beta Labs')).toBeTruthy()
    expect(within(thirdRow).queryByText('官方')).toBeNull()
    expect(within(thirdRow).queryByText('已安装')).toBeNull()
    expect(within(thirdParty).getByText(/由各自的作者维护/)).toBeTruthy()
    expect(
      within(thirdRow)
        .getByRole('link', { name: /beta\.example/ })
        .getAttribute('href'),
    ).toBe('https://beta.example/relay')

    // 预览失败（目录在预览时变了）就地说明
    await userEvent.click(within(catalog).getByRole('button', { name: '安装 Beta Relay' }))
    expect((await within(catalog).findByRole('alert')).textContent).toContain('请重新打开')

    await userEvent.click(within(catalog).getByRole('button', { name: '安装 Acme Cloud' }))
    const preview = await screen.findByRole('dialog', { name: '安装 Acme Cloud？' })
    expect(within(preview).getByText(/来自 Cairn 官方插件目录/)).toBeTruthy()
    expect(within(preview).getByText('官方')).toBeTruthy()
    expect(within(preview).getByText('作者：Cairn')).toBeTruthy()
    expect(within(preview).getByRole('link', { name: /acme\.example/ })).toBeTruthy()
    expect(within(preview).getByText('https://api.acme.example/v1')).toBeTruthy()
    expect(within(preview).getByText('https://api.acme.example.cn/v1')).toBeTruthy()
    expect(within(preview).getByText(/已安装同 ID 的插件/)).toBeTruthy()
    await userEvent.click(within(preview).getByRole('button', { name: '安装' }))
    expect(request).toHaveBeenCalledWith('providerCatalog.install', {
      id: 'acme',
      sha256: 'a'.repeat(64),
    })
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '安装 Acme Cloud？' })).toBeNull(),
    )
    await waitFor(() => {
      const row = within(catalog).getByRole('button', { name: '安装 Acme Cloud' })
      expect(row.textContent).toBe('已安装')
      expect((row as HTMLButtonElement).disabled).toBe(true)
    })
  }, 20_000)

  it('shows an empty catalog and a failed catalog install', async () => {
    let empty = true
    const acme = { id: 'acme', name: 'Acme Cloud', origin: 'third-party', templates: [] }
    setup(
      {},
      {
        'providerCatalog.list': () => ({
          source: 'https://github.com/960602906/cairn-provider-plugins',
          origin: 'github',
          pinned: false,
          // 没有 source 的项（当前目录仓库 main 的格式）列在第三方
          plugins: empty ? [] : [{ id: 'acme', name: 'Acme Cloud', source: 'third-party' }],
        }),
        'providerCatalog.preview': () => ({
          replaces: false,
          sha256: 'b'.repeat(64),
          plugin: acme,
        }),
        'providerCatalog.install': () => {
          throw new RpcError('providers.catalog.changed')
        },
      },
    )
    await open()
    await openPluginsPanel()
    const panel = pluginsPanel()
    await userEvent.click(within(panel).getByRole('button', { name: '官方目录' }))
    let catalog = await screen.findByRole('dialog', { name: '官方供应商插件' })
    expect(await within(catalog).findByText('目录中还没有插件。')).toBeTruthy()
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '官方供应商插件' })).toBeNull())

    empty = false
    await userEvent.click(within(panel).getByRole('button', { name: '官方目录' }))
    catalog = await screen.findByRole('dialog', { name: '官方供应商插件' })
    expect(await within(catalog).findByRole('region', { name: '第三方插件' })).toBeTruthy()
    expect(within(catalog).queryByRole('region', { name: '官方插件' })).toBeNull()
    await userEvent.click(await within(catalog).findByRole('button', { name: '安装 Acme Cloud' }))
    const preview = await screen.findByRole('dialog', { name: '安装 Acme Cloud？' })
    expect(within(preview).getByText('第三方')).toBeTruthy()
    await userEvent.click(within(preview).getByRole('button', { name: '安装' }))
    await userEvent.keyboard('{Escape}')
    expect((await within(panel).findByRole('alert')).textContent).toContain('无法安装插件')
  })

  it('shows service and plugin icons, and falls back when an icon fails to load', async () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo='
    const plugin = {
      id: 'acme',
      name: 'Acme Cloud',
      homepage: 'https://acme.example',
      templates: [
        {
          id: 'acme.gateway',
          kind: 'openai',
          category: 'relay',
          displayName: 'Acme Gateway',
          baseUrl: 'https://api.acme.example/v1',
          icon: 'https://acme.example/gateway.png',
          requiresKey: true,
          models: [],
          modelDefaults: cap,
          pluginId: 'acme',
        },
      ],
    }
    const { request } = setup(
      { providers: [{ ...deepseek, id: 'kimi', template: 'moonshot', displayName: 'Kimi' }] },
      {
        'providerPlugin.list': () => ({ plugins: [plugin], skipped: [] }),
        'providerIcon.resolve': (params: never) => {
          const source = params as { homepage?: string; icon?: string }
          if (source.homepage === 'https://www.moonshot.ai') return { dataUrl: icon }
          if (source.homepage === 'https://www.siliconflow.com') return { dataUrl: icon }
          if (source.icon === 'https://acme.example/gateway.png') return { dataUrl: icon }
          if (source.homepage === 'https://acme.example') return { dataUrl: icon }
          if (source.homepage === 'https://openrouter.ai') throw new Error('offline')
          return {}
        },
      },
    )
    await open()
    // 已保存的供应商卡片也用目录项的图标
    const card = providerButtons()[0]!
    await waitFor(() => expect(card.querySelector(`img[src="${icon}"]`)).not.toBeNull())

    const silicon = within(catalogGroup()).getByRole('button', { name: /^SiliconFlow/ })
    await waitFor(() => expect(silicon.querySelector('img')).not.toBeNull())
    fireEvent.error(silicon.querySelector('img')!)
    expect(silicon.querySelector('img')).toBeNull()
    expect(within(silicon).getByText('S')).toBeTruthy()
    // 内置品牌图标的服务不请求网站图标
    expect(request).not.toHaveBeenCalledWith(
      'providerIcon.resolve',
      expect.objectContaining({ homepage: 'https://openai.com' }),
    )
    // 请求失败、没有图标的服务显示首字母（目录列表项，不是快捷图标）
    const group = catalogGroup()
    expect(
      within(within(group).getByRole('button', { name: /^OpenRouter/ })).getByText('O'),
    ).toBeTruthy()
    const tile = within(group).getByRole('button', { name: /^Acme Gateway/ })
    await waitFor(() => expect(tile.querySelector('img')).not.toBeNull())
    await openPluginsPanel()
    const installed = within(pluginsPanel()).getByRole('list', { name: '已安装的插件' })
    await waitFor(() => expect(installed.querySelector('img')).not.toBeNull())
    expect(request).toHaveBeenCalledWith('providerIcon.resolve', {
      homepage: 'https://www.moonshot.ai',
      baseUrl: 'https://api.moonshot.ai/v1',
      keysUrl: 'https://platform.moonshot.ai/console/api-keys',
    })
  })

  it('toggles the plugins panel from the page footer', async () => {
    setup()
    await open()
    expect(screen.queryByLabelText('供应商插件')).toBeNull()
    await openPluginsPanel()
    expect(screen.getByLabelText('供应商插件')).toBeTruthy()
    await userEvent.click(screen.getByRole('button', { name: '插件' }))
    await waitFor(() => expect(screen.queryByLabelText('供应商插件')).toBeNull())
  })

  it('uses suggested models when testing a vendor before any models are saved', async () => {
    const { request } = setup(
      {},
      {
        'provider.models': () => ({
          ok: true,
          models: [{ id: 'kimi-k3' }, { id: 'stray-model' }],
        }),
        'provider.test': () => ({ ok: true, latencyMs: 55 }),
      },
    )
    await open()
    const card = await addService(/^Kimi/)
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-kimi')
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'provider.test',
        expect.objectContaining({ modelId: 'kimi-k3' }),
        { timeoutMs: 60_000 },
      ),
    )
  })

  it('does not call provider.test when model fetch fails during test', async () => {
    const { request } = setup(
      {},
      { 'provider.models': () => ({ ok: false, error: { code: 'network.error' } }) },
    )
    await open()
    const card = await addService(/^OpenRouter/)
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-or-bad')
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'provider.models',
        expect.objectContaining({ secret: 'sk-or-bad' }),
        { timeoutMs: 60_000 },
      ),
    )
    expect(request).not.toHaveBeenCalledWith('provider.test', expect.anything(), expect.anything())
  })

  it('fetches models during test connection when none are enabled yet', async () => {
    const { request } = setup(
      {},
      {
        'provider.models': () => ({
          ok: true,
          models: [{ id: 'meta-llama/llama-3.1-8b-instruct' }],
        }),
        'provider.test': () => ({ ok: true, latencyMs: 88 }),
      },
    )
    await open()
    const card = await addService(/^OpenRouter/)
    await userEvent.type(within(card).getByLabelText('API Key'), 'sk-or-key')
    await userEvent.click(within(card).getByRole('button', { name: '测试连接' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith(
        'provider.models',
        expect.objectContaining({
          provider: expect.objectContaining({ id: 'openrouter', template: 'openrouter' }),
        }),
        { timeoutMs: 60_000 },
      ),
    )
    await waitFor(() => expect(within(card).getByText(/88 ms/)).toBeTruthy())
    expect(request).toHaveBeenCalledWith(
      'provider.test',
      expect.objectContaining({
        modelId: 'meta-llama/llama-3.1-8b-instruct',
        secret: 'sk-or-key',
      }),
      { timeoutMs: 60_000 },
    )
  })

  it('applies compat when switching back to the template primary kind', async () => {
    const plugin = {
      id: 'dual',
      name: 'Dual Cloud',
      templates: [
        {
          id: 'dual.gateway',
          kind: 'openai' as const,
          kinds: ['openai', 'anthropic'] as const,
          kindBaseUrls: {
            openai: 'https://gateway.dual.example/v1',
            anthropic: 'https://api.anthropic.com',
          },
          category: 'relay' as const,
          displayName: 'Dual Gateway',
          baseUrl: 'https://gateway.dual.example/v1',
          requiresKey: true,
          compat: { maxTokensField: 'max_tokens' as const },
          models: [],
          modelDefaults: cap,
          pluginId: 'dual',
        },
      ],
    }
    setup({}, { 'providerPlugin.list': () => ({ plugins: [plugin], skipped: [] }) })
    await open()
    const card = await addService(/^Dual Gateway/)
    const format = within(card).getByRole('radiogroup', { name: '接口格式' })
    await userEvent.click(within(format).getByRole('radio', { name: 'Anthropic' }))
    await userEvent.click(within(format).getByRole('radio', { name: 'OpenAI' }))
    await expandAdvanced(card)
    expect((within(card).getByLabelText('输出上限字段') as HTMLSelectElement).value).toBe(
      'max_tokens',
    )
  })

  it('switches OpenRouter API format and updates the draft', async () => {
    setup()
    await open()
    const card = await addService(/^OpenRouter/)
    const format = within(card).getByRole('radiogroup', { name: '接口格式' })
    await userEvent.click(within(format).getByRole('radio', { name: 'Anthropic' }))
    await expandAdvanced(card)
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://openrouter.ai/api',
    )
    await userEvent.click(within(format).getByRole('radio', { name: 'OpenAI' }))
    await expandAdvanced(card)
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://openrouter.ai/api/v1',
    )
  })

  it('saves an added protocol with the sibling credential ref', async () => {
    const { updates, request } = setup(
      {
        providers: [
          {
            id: 'openrouter',
            kind: 'openai',
            displayName: 'OpenRouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            template: 'openrouter',
            credentialRef: 'openrouter',
            models: [],
          },
        ],
      },
      { 'provider.test': () => ({ ok: true, latencyMs: 12 }) },
    )
    await open()
    const row = providerButtons()[0]!
    await userEvent.click(within(row).getByRole('button', { name: '添加其他协议' }))
    const card = screen.getByRole('dialog', { name: '新供应商' })
    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]!.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'openrouter', credentialRef: 'openrouter' }),
        expect.objectContaining({
          id: 'openrouter-anthropic',
          kind: 'anthropic',
          credentialRef: 'openrouter',
          template: 'openrouter',
        }),
      ]),
    )
    expect(request).not.toHaveBeenCalledWith('credentials.set', expect.anything())
  })

  it('hides a catalog tile after a protocol is saved and offers another OpenRouter protocol', async () => {
    setup({
      providers: [
        {
          id: 'openrouter',
          kind: 'openai',
          displayName: 'OpenRouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          template: 'openrouter',
          credentialRef: 'openrouter',
          models: [],
        },
      ],
    })
    await open()
    expect(within(catalogGroup()).queryByRole('button', { name: /^OpenRouter/ })).toBeNull()
    const row = providerButtons()[0]!
    expect(within(row).getByRole('button', { name: '添加其他协议' })).toBeTruthy()

    await userEvent.click(within(row).getByRole('button', { name: '添加其他协议' }))
    const card = screen.getByRole('dialog', { name: '新供应商' })
    expect(within(card).getByRole('radiogroup', { name: '接口格式' })).toBeTruthy()
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    await expandAdvanced(card)
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://openrouter.ai/api',
    )
  })

  it('labels installed plugins by where they came from, never by what the file claims', async () => {
    const template = {
      id: 'x.api',
      kind: 'openai',
      category: 'relay',
      displayName: 'X API',
      baseUrl: 'https://api.x-labs.example/v1',
      requiresKey: true,
      models: [],
      modelDefaults: cap,
    }
    const plugins = [
      {
        id: 'groq',
        name: 'Groq',
        author: 'Cairn',
        homepage: 'https://groq.com',
        origin: 'official',
        templates: [{ ...template, id: 'groq.api', pluginId: 'groq' }],
      },
      {
        id: 'beta',
        name: 'Beta Relay',
        author: 'Beta Labs',
        origin: 'third-party',
        templates: [{ ...template, id: 'beta.api', pluginId: 'beta' }],
      },
      { id: 'mine', name: 'Mine', templates: [{ ...template, id: 'mine.api', pluginId: 'mine' }] },
    ]
    setup(
      {},
      {
        'providerPlugin.list': () => ({ plugins, skipped: [] }),
        'providerPlugin.pick': () => ({ path: '/downloads/fake-official.json' }),
        // 主进程对文件安装总是给出 local，与文件里写的 source 无关
        'providerPlugin.install': () => ({
          installed: false,
          replaces: false,
          plugin: {
            id: 'fake',
            name: 'Fake Official',
            author: 'Cairn',
            origin: 'local',
            templates: [template],
          },
        }),
      },
    )
    await open()
    await openPluginsPanel()
    const installed = within(pluginsPanel()).getByRole('list', { name: '已安装的插件' })
    const [groq, beta, mine] = within(installed).getAllByRole('listitem')
    expect(within(groq!).getByText('官方')).toBeTruthy()
    expect(within(groq!).getByText('作者：Cairn')).toBeTruthy()
    expect(
      within(groq!)
        .getByRole('link', { name: /groq\.com/ })
        .getAttribute('href'),
    ).toBe('https://groq.com')
    expect(within(beta!).getByText('第三方')).toBeTruthy()
    expect(within(beta!).queryByText('官方')).toBeNull()
    // 没有记录来源（旧版本安装）的按本地文件显示
    expect(within(mine!).getByText('本地文件')).toBeTruthy()

    await userEvent.click(within(pluginsPanel()).getByRole('button', { name: '从文件安装…' }))
    const preview = await screen.findByRole('dialog', { name: '安装 Fake Official？' })
    expect(within(preview).getByText('本地文件')).toBeTruthy()
    expect(within(preview).queryByText('官方')).toBeNull()
    expect(within(preview).getByText(/来自本地文件/)).toBeTruthy()
  })

  it('shows default model, relay badges, quick test, and category filtering on main page', async () => {
    const { request } = setup(
      {
        providers: [deepseek, gateway],
        defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
      },
      {
        'provider.test': () => ({ ok: true, latencyMs: 42 }),
      },
    )
    await open()
    const dsCard = providerButtons()[0]!
    expect(within(dsCard).getByText(/默认：DeepSeek V4\.1 Flash/)).toBeTruthy()
    const gwCard = providerButtons()[1]!
    expect(within(gwCard).getByText('第三方中转')).toBeTruthy()
    expect(within(gwCard).getByText('Anthropic')).toBeTruthy()

    // 卡片内直接发起连接测试并显示延迟
    await userEvent.click(within(dsCard).getByRole('button', { name: '测试 DeepSeek 连接' }))
    expect(await within(dsCard).findByText('42 ms')).toBeTruthy()
    expect(request).toHaveBeenCalledWith(
      'provider.test',
      expect.objectContaining({ modelId: 'deepseek-flash' }),
      { timeoutMs: 60_000 },
    )

    // 目录支持按类别筛选，中文界面展示国内接入点主机名
    const group = catalogGroup()
    expect(within(group).getByText('dashscope.aliyuncs.com')).toBeTruthy()
    const tabs = screen.getByRole('tablist', { name: '按类别筛选' })
    await userEvent.click(within(tabs).getByRole('tab', { name: '聚合平台与中转' }))
    expect(within(group).getByRole('button', { name: /^OpenRouter/ })).toBeTruthy()
    expect(within(group).queryByRole('button', { name: /^Qwen/ })).toBeNull()
    await userEvent.click(within(tabs).getByRole('tab', { name: '全部' }))
    expect(within(group).getByRole('button', { name: /^Qwen/ })).toBeTruthy()
  })

  it('switches template source to relay directly and supports batch model actions and one-click default', async () => {
    const { updates } = setup(
      {
        providers: [
          {
            ...deepseek,
            catalog: [
              { id: 'deepseek-flash', displayName: 'DeepSeek V4.1 Flash' },
              { id: 'deepseek-v4-pro' },
              { id: 'deepseek-r2', displayName: 'DeepSeek R2' },
            ],
          },
        ],
        defaultModel: { providerId: 'deepseek', modelId: 'deepseek-flash' },
      },
      {},
    )
    await open()
    const card = await editProvider(/^DeepSeek/)

    // 支持按全部 / 已启用筛选、批量启用与一键设为默认
    const modelFilter = within(card).getByRole('tablist', { name: '按启用状态筛选' })
    await userEvent.click(within(modelFilter).getByRole('tab', { name: '已启用 2' }))
    expect(within(card).queryByRole('switch', { name: '添加 DeepSeek R2' })).toBeNull()
    await userEvent.click(within(modelFilter).getByRole('tab', { name: '全部 3' }))
    await userEvent.click(within(card).getByRole('button', { name: '全部启用' }))
    expect(within(card).getByText('已启用 3 / 3 个模型')).toBeTruthy()
    await userEvent.click(within(card).getByRole('button', { name: '全部停用' }))
    // 默认模型受保护不会被批量停用
    expect(within(card).getByText('已启用 1 / 3 个模型')).toBeTruthy()

    await userEvent.click(within(card).getByRole('button', { name: '将 DeepSeek R2 设为默认模型' }))

    // 模板无需展开高级区即可直接切到第三方中转并修改 Base URL，切回官方后恢复官方地址
    const sourceGroup = within(card).getByRole('radiogroup', { name: '来源' })
    await userEvent.click(within(sourceGroup).getByRole('radio', { name: '第三方中转' }))
    const urlInput = within(card).getByLabelText('Base URL') as HTMLInputElement
    await userEvent.clear(urlInput)
    await userEvent.type(urlInput, 'https://relay.example.com/v1')
    await userEvent.click(within(sourceGroup).getByRole('radio', { name: '官方' }))
    expect(within(card).queryByLabelText('Base URL')).toBeNull()
    await userEvent.click(within(sourceGroup).getByRole('radio', { name: '第三方中转' }))
    expect((within(card).getByLabelText('Base URL') as HTMLInputElement).value).toBe(
      'https://api.deepseek.com',
    )

    await userEvent.click(within(card).getByRole('button', { name: '保存' }))
    await waitFor(() => expect(updates).toHaveLength(1))
    expect(updates[0]).toMatchObject({
      defaultModel: { providerId: 'deepseek', modelId: 'deepseek-r2' },
    })
  })
})
