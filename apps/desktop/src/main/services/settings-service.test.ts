import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RpcError } from '@cairn/protocol'
import { createMemoryStorage } from '@cairn/storage'
import { createSettingsService } from './settings-service.js'

let dir: string
let file: string

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cairn-settings-'))
  file = join(dir, 'settings.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const read = () => JSON.parse(readFileSync(file, 'utf8')) as unknown

describe('createSettingsService', () => {
  it('follows the system language until a locale is saved', () => {
    const onError = vi.fn()
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-Hans-CN'],
        onError,
      }).get(),
    ).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['fr-FR'],
        onError,
      }).get(),
    ).toEqual({ locale: 'en-US', providers: [], onboardingSeen: false })
    expect(onError).not.toHaveBeenCalled()
    expect(existsSync(file)).toBe(false)
  })

  it('saves the permission mode; defaults to full-access when missing or invalid', () => {
    writeFileSync(file, JSON.stringify({ permissionMode: 'yolo' }))
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    expect(settings.permissionMode()).toBe('full-access')
    expect(settings.update({ permissionMode: 'read-only' })).toEqual({
      locale: 'zh-CN',
      providers: [],
      onboardingSeen: false,
      permissionMode: 'read-only',
    })
    expect(settings.permissionMode()).toBe('read-only')
    expect(read()).toEqual({ permissionMode: 'read-only' })
    settings.update({ locale: 'en-US' })
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).permissionMode(),
    ).toBe('read-only')
  })

  it('saves the theme, migrates legacy values, and ignores invalid ones', () => {
    writeFileSync(file, JSON.stringify({ theme: 'sepia' }))
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    expect(settings.update({ theme: 'dark' })).toEqual({
      locale: 'zh-CN',
      providers: [],
      onboardingSeen: false,
      theme: 'dark',
    })
    expect(read()).toEqual({ theme: 'dark' })
    const reread = () =>
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get().theme
    expect(reread()).toBe('dark')

    // 旧版本保存的配色名按明暗归到浅色 / 深色；Prism 套装原样保留。
    for (const [stored, expected] of [
      ['system', 'system'],
      ['light', 'light'],
      ['dark', 'dark'],
      ['paper', 'light'],
      ['tundra', 'light'],
      ['graphite', 'dark'],
      ['obsidian', 'dark'],
      ['bluestone', 'dark'],
      ['slate', 'dark'],
      ['prism-crystal-obsidian', 'prism-crystal-obsidian'],
      ['prism-alabaster-charcoal', 'prism-alabaster-charcoal'],
      ['prism-obsidian-dark', 'prism-obsidian-dark'],
      ['prism-warm-charcoal', 'prism-warm-charcoal'],
      ['prism-daylight-crystal', 'prism-daylight-crystal'],
      ['prism-warm-alabaster', 'prism-warm-alabaster'],
    ] as const) {
      writeFileSync(file, JSON.stringify({ theme: stored }))
      expect(reread()).toBe(expected)
    }
  })

  it('saves the shell preference; omitted when missing or invalid (M2-09)', () => {
    writeFileSync(file, JSON.stringify({ shell: 'fish' }))
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    expect(settings.shell()).toBeUndefined()
    expect(settings.update({ shell: 'cmd' })).toEqual({
      locale: 'zh-CN',
      providers: [],
      onboardingSeen: false,
      shell: 'cmd',
    })
    expect(settings.shell()).toBe('cmd')
    expect(read()).toEqual({ shell: 'cmd' })
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).shell(),
    ).toBe('cmd')
  })

  it('drops removed external terminal fields on the next write (ADR-0058 → 0063)', () => {
    writeFileSync(
      file,
      JSON.stringify({ externalTerminal: 'custom', externalTerminalCommand: 'wezterm' }),
    )
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    settings.update({ theme: 'dark' })
    expect(read()).toEqual({ theme: 'dark' })
  })

  it('saves the sandbox settings, including danger-full-access, and migrates legacy factory defaults', () => {
    writeFileSync(
      file,
      JSON.stringify({
        sandboxProfile: 'workspace-write',
        sandboxNetwork: 'none',
        sandboxUnavailable: 'deny',
      }),
    )
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get(),
    ).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })

    writeFileSync(
      file,
      JSON.stringify({
        sandboxProfile: 'nope',
        sandboxNetwork: 'everywhere',
        sandboxUnavailable: 'allow',
      }),
    )
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })

    expect(
      settings.update({
        sandboxProfile: 'danger-full-access',
        sandboxNetwork: 'internet',
        sandboxUnavailable: 'ask',
      }),
    ).toEqual({
      locale: 'zh-CN',
      providers: [],
      onboardingSeen: false,
      sandboxProfile: 'danger-full-access',
      sandboxNetwork: 'internet',
      sandboxUnavailable: 'ask',
    })
    expect(read()).toEqual({
      sandboxProfile: 'danger-full-access',
      sandboxNetwork: 'internet',
      sandboxUnavailable: 'ask',
    })
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get(),
    ).toMatchObject({
      sandboxProfile: 'danger-full-access',
      sandboxNetwork: 'internet',
      sandboxUnavailable: 'ask',
    })

    writeFileSync(
      file,
      JSON.stringify({
        sandboxProfile: 'read-only',
        sandboxNetwork: 'private',
        sandboxUnavailable: 'ask',
      }),
    )
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get(),
    ).toMatchObject({
      sandboxProfile: 'read-only',
      sandboxNetwork: 'private',
      sandboxUnavailable: 'ask',
    })
  })

  it('saves the custom instructions; blank or null clears them (M1-13b)', () => {
    writeFileSync(file, JSON.stringify({ instructions: 42 }))
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    expect(settings.instructions()).toBeUndefined()
    expect(settings.update({ instructions: 'Use pnpm.' })).toEqual({
      locale: 'zh-CN',
      providers: [],
      onboardingSeen: false,
      instructions: 'Use pnpm.',
    })
    expect(settings.instructions()).toBe('Use pnpm.')
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).instructions(),
    ).toBe('Use pnpm.')
    settings.update({ instructions: '  \n' })
    expect(settings.instructions()).toBeUndefined()
    expect(read()).toEqual({})
    settings.update({ instructions: 'again' })
    settings.update({ instructions: null })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
  })

  it('saves updates and reads them back on the next start', () => {
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.update({ locale: 'en-US' })).toEqual({
      locale: 'en-US',
      providers: [],
      onboardingSeen: false,
    })
    expect(settings.get()).toEqual({ locale: 'en-US', providers: [], onboardingSeen: false })
    expect(read()).toEqual({ locale: 'en-US' })
    expect(existsSync(`${file}.tmp`)).toBe(false)
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get(),
    ).toEqual({ locale: 'en-US', providers: [], onboardingSeen: false })
  })

  it('keeps unknown fields written by other versions', () => {
    writeFileSync(file, JSON.stringify({ locale: 'zh-CN', fontSize: 14 }))
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['en-US'],
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    settings.update({ locale: 'en-US' })
    expect(read()).toEqual({ locale: 'en-US', fontSize: 14 })
  })

  it('leaves settings that are missing or undefined in the patch unchanged', () => {
    writeFileSync(file, JSON.stringify({ locale: 'en-US' }))
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.update({})).toEqual({
      locale: 'en-US',
      providers: [],
      onboardingSeen: false,
    })
    expect(settings.update({ locale: undefined })).toEqual({
      locale: 'en-US',
      providers: [],
      onboardingSeen: false,
    })
    expect(read()).toEqual({ locale: 'en-US' })
  })

  it.each([
    ['invalid JSON', '{ not json'],
    ['a JSON array', '[]'],
    ['a JSON string', '"zh-CN"'],
  ])('falls back to defaults when the file holds %s', (_name, content) => {
    writeFileSync(file, content)
    const onError = vi.fn()
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
      onError,
    })
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
    expect(onError).toHaveBeenCalledOnce()
    settings.update({ locale: 'en-US' })
    expect(read()).toEqual({ locale: 'en-US' })
  })

  it('uses the system language when the saved locale is not supported', () => {
    writeFileSync(file, JSON.stringify({ locale: 'fr-FR' }))
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-TW'],
      }).get(),
    ).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
  })

  it('reports unreadable files and still starts', () => {
    // 同名目录：读取失败但不是 ENOENT
    mkdirSync(file)
    const onError = vi.fn()
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => [],
        onError,
      }).get(),
    ).toEqual({ locale: 'en-US', providers: [], onboardingSeen: false })
    expect(onError).toHaveBeenCalledOnce()
  })

  it('fails with settings.write_failed and keeps the previous settings', () => {
    const onError = vi.fn()
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file: join(dir, 'missing', 'settings.json'),
      systemLocales: () => ['zh-CN'],
      onError,
    })
    let thrown: unknown
    try {
      settings.update({ locale: 'en-US' })
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(RpcError)
    expect((thrown as RpcError).toInfo()).toEqual({ code: 'settings.write_failed' })
    expect(onError).toHaveBeenCalledOnce()
    expect(settings.get()).toEqual({ locale: 'zh-CN', providers: [], onboardingSeen: false })
  })

  it('records that the first-run welcome was seen and can reset it (M5-09)', () => {
    const settings = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(settings.get().onboardingSeen).toBe(false)
    expect(settings.update({ onboardingSeen: true }).onboardingSeen).toBe(true)
    expect(read()).toEqual({ onboardingSeen: true })
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get().onboardingSeen,
    ).toBe(true)

    expect(settings.update({ onboardingSeen: false }).onboardingSeen).toBe(false)
    expect(read()).toEqual({})
  })

  it('treats a non-boolean stored onboarding value as not seen', () => {
    writeFileSync(file, JSON.stringify({ onboardingSeen: 'yes' }))
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get().onboardingSeen,
    ).toBe(false)
  })

  it('ignores the legacy themePlugin setting', () => {
    writeFileSync(file, JSON.stringify({ themePlugin: 'prism-optical.obsidian-dark' }))
    expect(
      createSettingsService({
        storage: createMemoryStorage(),
        file,
        systemLocales: () => ['zh-CN'],
      }).get(),
    ).not.toHaveProperty('themePlugin')
  })
})

describe('model settings', () => {
  const model = {
    id: 'deepseek-chat',
    contextWindow: 128_000,
    maxOutputTokens: 8_192,
    supportsTools: true,
    supportsParallelToolCalls: true,
    supportsReasoning: false,
  }
  const deepseek = {
    id: 'deepseek',
    kind: 'openai' as const,
    displayName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    credentialRef: 'deepseek',
    models: [model],
  }
  const ollama = {
    id: 'ollama',
    kind: 'openai' as const,
    displayName: 'Ollama',
    baseUrl: 'http://localhost:11434/v1',
    models: [{ ...model, id: 'qwen3' }],
  }
  const ref = { providerId: 'deepseek', modelId: 'deepseek-chat' }
  const setup = () => {
    const storage = createMemoryStorage()
    const settings = createSettingsService({ storage, file, systemLocales: () => ['zh-CN'] })
    return { storage, settings }
  }

  it('saves providers in storage and the default model in the file', () => {
    const { storage, settings } = setup()
    expect(settings.update({ providers: [deepseek, ollama], defaultModel: ref })).toEqual({
      locale: 'zh-CN',
      providers: [deepseek, ollama],
      onboardingSeen: false,
      defaultModel: ref,
    })
    expect(storage.providers.list()).toEqual([deepseek, ollama])
    expect(read()).toEqual({ defaultModel: ref })
    expect(settings.provider('ollama')).toEqual(ollama)
    expect(settings.provider('missing')).toBeUndefined()
    expect(settings.hasModel(ref)).toBe(true)
    expect(settings.hasModel({ providerId: 'deepseek', modelId: 'qwen3' })).toBe(false)
    expect(settings.hasModel({ providerId: 'missing', modelId: 'x' })).toBe(false)

    const reopened = createSettingsService({ storage, file, systemLocales: () => ['zh-CN'] })
    expect(reopened.get().defaultModel).toEqual(ref)
  })

  it('rejects a default model that is not configured', () => {
    const { settings } = setup()
    settings.update({ providers: [ollama] })
    for (const defaultModel of [ref, { providerId: 'ollama', modelId: 'deepseek-chat' }]) {
      let thrown: unknown
      try {
        settings.update({ defaultModel })
      } catch (error) {
        thrown = error
      }
      expect((thrown as RpcError).toInfo()).toMatchObject({
        code: 'settings.invalid_default_model',
      })
    }
    // 同一次更新中加入的提供方可以作为默认模型
    expect(
      settings.update({ providers: [ollama, deepseek], defaultModel: ref }).defaultModel,
    ).toEqual(ref)
  })

  it('clears the default model with null or when its provider or model is removed', () => {
    const { settings } = setup()
    settings.update({ providers: [deepseek, ollama], defaultModel: ref })
    expect(settings.update({ defaultModel: null })).not.toHaveProperty('defaultModel')
    expect(read()).toEqual({})

    settings.update({ defaultModel: ref })
    expect(
      settings.update({ providers: [{ ...deepseek, models: [] }, ollama] }),
    ).not.toHaveProperty('defaultModel')
    expect(read()).toEqual({})
  })

  it('ignores an invalid or unknown default model in the file', () => {
    const { storage } = setup()
    storage.providers.replaceAll([deepseek])
    for (const defaultModel of [
      { providerId: 'deepseek' },
      'x',
      { providerId: 'gone', modelId: 'm' },
    ]) {
      writeFileSync(file, JSON.stringify({ defaultModel }))
      const settings = createSettingsService({ storage, file, systemLocales: () => ['zh-CN'] })
      expect(settings.get()).not.toHaveProperty('defaultModel')
    }
  })

  it('saves the goal judge model independently from the default model', () => {
    const { storage, settings } = setup()
    const judgeRef = { providerId: 'ollama', modelId: 'qwen3' }
    settings.update({ providers: [deepseek, ollama], defaultModel: ref })
    expect(settings.update({ goalJudgeModel: judgeRef })).toMatchObject({
      defaultModel: ref,
      goalJudgeModel: judgeRef,
    })
    expect(read()).toEqual({ defaultModel: ref, goalJudgeModel: judgeRef })
    const reopened = createSettingsService({ storage, file, systemLocales: () => ['zh-CN'] })
    expect(reopened.get().goalJudgeModel).toEqual(judgeRef)

    expect(settings.update({ goalJudgeModel: null })).not.toHaveProperty('goalJudgeModel')
    settings.update({ goalJudgeModel: judgeRef })
    expect(
      settings.update({ providers: [deepseek, { ...ollama, models: [] }] }),
    ).not.toHaveProperty('goalJudgeModel')
    expect(settings.get().defaultModel).toEqual(ref)
  })

  it('rejects or ignores a goal judge model that is not configured', () => {
    const { storage, settings } = setup()
    settings.update({ providers: [ollama] })
    expect(() => settings.update({ goalJudgeModel: ref })).toThrow(
      expect.objectContaining({ code: 'settings.invalid_goal_judge_model' }),
    )
    // 同一次更新中加入的提供方可以作为判定模型
    expect(
      settings.update({ providers: [ollama, deepseek], goalJudgeModel: ref }).goalJudgeModel,
    ).toEqual(ref)

    for (const goalJudgeModel of [
      'x',
      { providerId: 'deepseek' },
      { providerId: 'gone', modelId: 'm' },
    ]) {
      writeFileSync(file, JSON.stringify({ goalJudgeModel }))
      const reopened = createSettingsService({ storage, file, systemLocales: () => ['zh-CN'] })
      expect(reopened.get()).not.toHaveProperty('goalJudgeModel')
    }
  })

  it('keeps the previous providers when the file cannot be written', () => {
    const storage = createMemoryStorage()
    storage.providers.replaceAll([ollama])
    const onError = vi.fn()
    const settings = createSettingsService({
      storage,
      file: join(dir, 'missing', 'settings.json'),
      systemLocales: () => ['zh-CN'],
      onError,
    })
    expect(() => settings.update({ providers: [deepseek] })).toThrow(RpcError)
    expect(storage.providers.list()).toEqual([ollama])
    expect(onError).toHaveBeenCalledOnce()
  })

  it('gives the host model config with merged compat and the credential ref', () => {
    const { settings } = setup()
    const proxy = {
      ...deepseek,
      id: 'gateway',
      baseUrl: 'http://127.0.0.1:3425/v1',
      compat: { thinkingFormat: 'deepseek' as const, maxTokensField: 'max_tokens' as const },
      models: [
        {
          ...model,
          id: 'group/smart-split',
          compat: { maxTokensField: 'max_completion_tokens' as const },
        },
      ],
    }
    settings.update({ providers: [proxy, ollama] })
    expect(
      settings.hostModelConfig({ providerId: 'gateway', modelId: 'group/smart-split' }),
    ).toEqual({
      kind: 'openai',
      baseUrl: 'http://127.0.0.1:3425/v1',
      profile: {
        id: 'group/smart-split',
        contextWindow: 128_000,
        maxOutputTokens: 8_192,
        supportsTools: true,
        supportsParallelToolCalls: true,
        supportsReasoning: false,
      },
      compat: { thinkingFormat: 'deepseek', maxTokensField: 'max_completion_tokens' },
    })
    expect(settings.hostModelConfig({ providerId: 'fake', modelId: 'fake' })).toBeUndefined()
    expect(() => settings.hostModelConfig({ providerId: 'gateway', modelId: 'gone' })).toThrow(
      expect.objectContaining({ code: 'session.unknown_model' }),
    )
    expect(settings.credentialRef({ providerId: 'gateway', modelId: 'x' })).toBe('deepseek')
    expect(settings.credentialRef({ providerId: 'ollama', modelId: 'qwen3' })).toBeUndefined()
    expect(settings.credentialRef({ providerId: 'fake', modelId: 'x' })).toBeUndefined()
  })

  it('stores automatic session briefs as off only, and treats anything else as on (M3-04)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('sessionBrief')
    expect(settings.update({ sessionBrief: false })).toMatchObject({ sessionBrief: false })
    expect(read()).toEqual({ sessionBrief: false })
    expect(settings.update({ sessionBrief: true })).not.toHaveProperty('sessionBrief')
    expect(settings.get()).not.toHaveProperty('sessionBrief')
  })

  it('stores activity notifications as off only, and treats anything else as on (M4-06)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('activityNotifications')
    expect(settings.update({ activityNotifications: false })).toMatchObject({
      activityNotifications: false,
    })
    expect(read()).toEqual({ activityNotifications: false })
    expect(settings.update({ activityNotifications: true })).not.toHaveProperty(
      'activityNotifications',
    )
    expect(settings.get()).not.toHaveProperty('activityNotifications')
  })

  it('stores automatic memory as on only, off by default (M7-03)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('agentAutoMemory')
    expect(settings.update({ agentAutoMemory: true })).toMatchObject({ agentAutoMemory: true })
    expect(read()).toEqual({ agentAutoMemory: true })
    expect(settings.update({ agentAutoMemory: false })).not.toHaveProperty('agentAutoMemory')
    expect(settings.get()).not.toHaveProperty('agentAutoMemory')
  })

  it('stores generateFromChat as off only, on by default (M10-02)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('generateFromChat')
    expect(settings.update({ generateFromChat: false })).toMatchObject({
      generateFromChat: false,
    })
    expect(read()).toEqual({ generateFromChat: false })
    expect(settings.update({ generateFromChat: true })).not.toHaveProperty('generateFromChat')
    expect(settings.get()).not.toHaveProperty('generateFromChat')
  })

  it('stores allowSensitiveMemory as on only, off by default (M10-02)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('allowSensitiveMemory')
    expect(settings.update({ allowSensitiveMemory: true })).toMatchObject({
      allowSensitiveMemory: true,
    })
    expect(read()).toEqual({ allowSensitiveMemory: true })
    expect(settings.update({ allowSensitiveMemory: false })).not.toHaveProperty(
      'allowSensitiveMemory',
    )
    expect(settings.get()).not.toHaveProperty('allowSensitiveMemory')
  })

  it('stores Git avatars as on only, off by default (ADR-0060)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('gitGravatars')
    expect(settings.update({ gitGravatars: true })).toMatchObject({ gitGravatars: true })
    expect(read()).toEqual({ gitGravatars: true })
    expect(settings.update({ gitGravatars: false })).not.toHaveProperty('gitGravatars')
  })

  it('stores memoryEmbeddingModel for a configured provider and clears when provider is removed', () => {
    const { settings } = setup()
    settings.update({
      providers: [
        {
          id: 'openai',
          kind: 'openai',
          displayName: 'OpenAI',
          baseUrl: 'https://api.openai.com/v1',
          models: [
            {
              id: 'gpt-4o',
              contextWindow: 128_000,
              maxOutputTokens: 4096,
              supportsTools: true,
              supportsParallelToolCalls: true,
              supportsReasoning: false,
            },
          ],
        },
      ],
    })
    expect(() =>
      settings.update({ memoryEmbeddingModel: { providerId: 'missing', modelId: 'x' } }),
    ).toThrow()
    const updated = settings.update({
      memoryEmbeddingModel: { providerId: 'openai', modelId: 'text-embedding-3-small' },
    })
    expect(updated.memoryEmbeddingModel).toEqual({
      providerId: 'openai',
      modelId: 'text-embedding-3-small',
    })
    expect(settings.update({ memoryEmbeddingModel: null }).memoryEmbeddingModel).toBeUndefined()
    settings.update({
      memoryEmbeddingModel: { providerId: 'openai', modelId: 'text-embedding-3-small' },
    })

    // Deleting the provider clears memoryEmbeddingModel automatically.
    const afterDelete = settings.update({ providers: [] })
    expect(afterDelete.memoryEmbeddingModel).toBeUndefined()
  })

  it('stores prompt suggestions only when explicitly disabled', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('promptSuggestions')
    expect(settings.update({ promptSuggestions: false })).toMatchObject({
      promptSuggestions: false,
    })
    expect(read()).toEqual({ promptSuggestions: false })
    expect(settings.update({ promptSuggestions: true })).not.toHaveProperty('promptSuggestions')
    expect(read()).toEqual({})
  })

  it('stores hardware acceleration only when explicitly disabled', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('hardwareAcceleration')
    expect(settings.update({ hardwareAcceleration: false })).toMatchObject({
      hardwareAcceleration: false,
    })
    expect(read()).toEqual({ hardwareAcceleration: false })
    expect(settings.update({ hardwareAcceleration: true })).not.toHaveProperty(
      'hardwareAcceleration',
    )
    expect(read()).toEqual({})
  })

  it('stores LSP auto-start on edit only when explicitly enabled', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('lspAutoStartOnEdit')
    expect(settings.update({ lspAutoStartOnEdit: true })).toMatchObject({
      lspAutoStartOnEdit: true,
    })
    expect(read()).toEqual({ lspAutoStartOnEdit: true })
    expect(settings.update({ lspAutoStartOnEdit: false })).not.toHaveProperty('lspAutoStartOnEdit')
    expect(read()).toEqual({})
  })

  it('stores update preferences, check time and skipped/installed versions (M5-06)', () => {
    const { settings } = setup()
    expect(settings.get()).not.toHaveProperty('updateAutoCheck')
    expect(settings.get()).not.toHaveProperty('updateChannel')
    expect(settings.get()).not.toHaveProperty('updateLastCheckedAt')
    expect(settings.get()).not.toHaveProperty('updateSkippedVersion')
    expect(settings.get()).not.toHaveProperty('updateInstalledVersion')

    expect(
      settings.update({
        updateAutoCheck: false,
        updateLastCheckedAt: 1234,
        updateSkippedVersion: '0.1.1',
        updateInstalledVersion: '0.1.2',
      }),
    ).toMatchObject({
      updateAutoCheck: false,
      updateLastCheckedAt: 1234,
      updateSkippedVersion: '0.1.1',
      updateInstalledVersion: '0.1.2',
    })
    expect(read()).toEqual({
      updateAutoCheck: false,
      updateLastCheckedAt: 1234,
      updateSkippedVersion: '0.1.1',
      updateInstalledVersion: '0.1.2',
    })
    expect(settings.update({ updateAutoCheck: true })).not.toHaveProperty('updateAutoCheck')
    expect(settings.update({ updateSkippedVersion: null })).not.toHaveProperty(
      'updateSkippedVersion',
    )
    expect(settings.update({ updateInstalledVersion: null })).not.toHaveProperty(
      'updateInstalledVersion',
    )
    expect(read()).toEqual({ updateLastCheckedAt: 1234 })

    // 旧版本写入的 updateChannel 已不再读取。
    writeFileSync(
      file,
      JSON.stringify({
        updateChannel: 'nightly',
        updateLastCheckedAt: -1,
        updateSkippedVersion: 7,
        updateInstalledVersion: '../../evil',
      }),
    )
    const reloaded = createSettingsService({
      storage: createMemoryStorage(),
      file,
      systemLocales: () => ['zh-CN'],
    })
    expect(reloaded.get()).not.toHaveProperty('updateChannel')
    expect(reloaded.get()).not.toHaveProperty('updateLastCheckedAt')
    expect(reloaded.get()).not.toHaveProperty('updateSkippedVersion')
    expect(reloaded.get()).not.toHaveProperty('updateInstalledVersion')
  })

  it('persists and resets mcpToolLoadingMode and mcpLazyLoadThreshold (M15-02)', () => {
    const { settings } = setup()
    expect(settings.get().mcpToolLoadingMode).toBeUndefined()
    expect(settings.get().mcpLazyLoadThreshold).toBeUndefined()

    expect(settings.update({ mcpToolLoadingMode: 'lazy', mcpLazyLoadThreshold: 25 })).toMatchObject(
      {
        mcpToolLoadingMode: 'lazy',
        mcpLazyLoadThreshold: 25,
      },
    )
    expect(read()).toMatchObject({ mcpToolLoadingMode: 'lazy', mcpLazyLoadThreshold: 25 })

    // Resetting to defaults ('auto' / 15 / null) omits fields from file
    const reset = settings.update({ mcpToolLoadingMode: 'auto', mcpLazyLoadThreshold: 15 })
    expect(reset).not.toHaveProperty('mcpToolLoadingMode')
    expect(reset).not.toHaveProperty('mcpLazyLoadThreshold')
    expect(settings.update({ mcpToolLoadingMode: null, mcpLazyLoadThreshold: null })).toBeTruthy()
  })
})
