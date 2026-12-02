/**
 * 主题插件（与 `provider-plugin-service.ts` 保持同一模式）：
 * 应用数据目录 `theme-plugins/` 下的 JSON 文件，每个文件一个主题插件。
 *
 * - `list`：扫描目录（不递归，只看 `.json` 普通文件），无法加载的记入 `skipped`。
 * - `install`：先校验并返回预览，`confirm: true` 后以 `<插件 id>.json` 写入。
 * - `previewText` / `installText`：供官方目录使用，相对路径图标按来源地址解析后写入。
 * - `remove`：删除插件文件并清除来源记录。
 * - 来源校验：通过 `.provenance.json` 记录官方/第三方安装来源与 `sha256`，防伪造。
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  THEME_PLUGIN_MAX_BYTES,
  ThemePluginError,
  ThemePluginErrorCode,
  parseThemePlugin,
  resolveThemePluginIcon,
  themePluginInfo,
} from '@cairn/core'
import {
  PROVIDER_PLUGIN_ID_PATTERN,
  RpcError,
  type PluginOrigin,
  type ProviderPluginSkipped,
  type ThemePluginInfo,
  type ThemePluginManifest,
} from '@cairn/protocol'
import { PROVENANCE_FILE, type TextSource } from './provider-plugin-service.js'

export interface ThemePluginServiceOptions {
  /** 主题插件目录（应用数据目录下的 `theme-plugins/`）。 */
  readonly dir: string
  /** 让用户选择主题插件 JSON 文件；取消时返回 undefined。 */
  readonly pickFile?: () => Promise<string | undefined>
}

export interface ThemePluginService {
  list(): { plugins: ThemePluginInfo[]; skipped: ProviderPluginSkipped[] }
  pick(): Promise<{ path?: string }>
  install(input: { path: string; confirm?: boolean | undefined }): {
    installed: boolean
    replaces: boolean
    plugin: ThemePluginInfo
  }
  previewText(text: string, source: TextSource): { replaces: boolean; plugin: ThemePluginInfo }
  installText(
    text: string,
    source: TextSource,
  ): { installed: true; replaces: boolean; plugin: ThemePluginInfo }
  remove(input: { id: string }): Record<string, never>
}

interface Provenance {
  readonly origin: Exclude<PluginOrigin, 'local'>
  readonly sha256: string
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')

interface Loaded {
  readonly file: string
  readonly manifest: ThemePluginManifest
  readonly info: ThemePluginInfo
  readonly sha256: string
}

const missing = (error: unknown) => {
  const code = (error as { code?: unknown }).code
  return code === 'ENOENT' || code === 'ENOTDIR'
}

function rethrow(error: unknown): never {
  if (error instanceof ThemePluginError) {
    throw new RpcError(error.code, error.path ? { path: error.path } : undefined)
  }
  throw error
}

function parse(
  text: string,
  base?: string,
  origin: PluginOrigin = 'local',
): { manifest: ThemePluginManifest; info: ThemePluginInfo } {
  const parsed = parseThemePlugin(text)
  const manifest = base === undefined ? parsed : resolveThemePluginIcon(parsed, base)
  return { manifest, info: themePluginInfo(manifest, origin) }
}

function load(file: string): {
  manifest: ThemePluginManifest
  info: ThemePluginInfo
  sha256: string
} {
  const stat = fs.lstatSync(file)
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new ThemePluginError(ThemePluginErrorCode.Invalid, 'Not a regular file.')
  }
  if (stat.size > THEME_PLUGIN_MAX_BYTES) {
    throw new ThemePluginError(ThemePluginErrorCode.TooLarge, 'The theme plugin file is too large.')
  }
  const text = fs.readFileSync(file, 'utf8')
  return { ...parse(text), sha256: sha256(text) }
}

const serialize = (manifest: ThemePluginManifest) => `${JSON.stringify(manifest, null, 2)}\n`

const codeOf = (error: unknown): string =>
  error instanceof ThemePluginError ? error.code : ThemePluginErrorCode.Invalid

export function createThemePluginService(options: ThemePluginServiceOptions): ThemePluginService {
  const provenanceFile = path.join(options.dir, PROVENANCE_FILE)

  const readProvenance = (): Record<string, Provenance> => {
    try {
      const raw = JSON.parse(fs.readFileSync(provenanceFile, 'utf8')) as { plugins?: unknown }
      const out: Record<string, Provenance> = {}
      for (const [id, value] of Object.entries((raw.plugins ?? {}) as Record<string, unknown>)) {
        const record = value as Partial<Provenance> | null
        if (
          (record?.origin === 'official' || record?.origin === 'third-party') &&
          typeof record.sha256 === 'string'
        ) {
          out[id] = { origin: record.origin, sha256: record.sha256 }
        }
      }
      return out
    } catch {
      return {}
    }
  }

  const writeProvenance = (id: string, record: Provenance | undefined) => {
    const all = readProvenance()
    if (record) all[id] = record
    else if (id in all) delete all[id]
    else return
    fs.mkdirSync(options.dir, { recursive: true })
    const temp = `${provenanceFile}.${process.pid}.tmp`
    fs.writeFileSync(temp, `${JSON.stringify({ version: 1, plugins: all }, null, 2)}\n`)
    fs.renameSync(temp, provenanceFile)
  }

  const scan = (): { loaded: Loaded[]; all: Loaded[]; skipped: ProviderPluginSkipped[] } => {
    let names: string[]
    try {
      names = fs.readdirSync(options.dir)
    } catch (error) {
      if (missing(error)) return { loaded: [], all: [], skipped: [] }
      throw error
    }
    const loaded: Loaded[] = []
    const all: Loaded[] = []
    const skipped: ProviderPluginSkipped[] = []
    const seen = new Set<string>()
    const provenance = readProvenance()
    for (const name of names
      .filter((n) => !n.startsWith('.') && n.toLowerCase().endsWith('.json'))
      .sort()) {
      const file = path.join(options.dir, name)
      try {
        const loadedFile = load(file)
        const { manifest } = loadedFile
        const record = provenance[manifest.id]
        const origin: PluginOrigin =
          record !== undefined &&
          record.sha256 === loadedFile.sha256 &&
          path.basename(file) === `${manifest.id}.json`
            ? record.origin
            : 'local'
        const info = { ...loadedFile.info, origin }
        all.push({ file, manifest, info, sha256: loadedFile.sha256 })
        if (seen.has(manifest.id)) {
          skipped.push({ file: name, code: ThemePluginErrorCode.Duplicate })
          continue
        }
        seen.add(manifest.id)
        loaded.push({ file, manifest, info, sha256: loadedFile.sha256 })
      } catch (error) {
        if (missing(error)) continue
        skipped.push({ file: name, code: codeOf(error) })
      }
    }
    return { loaded, all, skipped }
  }

  const existingOf = (id: string) => scan().all.filter((item) => item.manifest.id === id)

  const write = (
    manifest: ThemePluginManifest,
    origin: Exclude<PluginOrigin, 'local'> | undefined,
  ): boolean => {
    const existing = existingOf(manifest.id)
    fs.mkdirSync(options.dir, { recursive: true })
    const dest = path.join(options.dir, `${manifest.id}.json`)
    const temp = `${dest}.${process.pid}.tmp`
    const text = serialize(manifest)
    fs.writeFileSync(temp, text)
    fs.renameSync(temp, dest)
    writeProvenance(manifest.id, origin ? { origin, sha256: sha256(text) } : undefined)
    for (const item of existing) {
      if (path.resolve(item.file) !== path.resolve(dest)) fs.rmSync(item.file, { force: true })
    }
    return existing.length > 0
  }

  const parseText = (text: string, source: TextSource) => {
    let parsed: { manifest: ThemePluginManifest; info: ThemePluginInfo }
    try {
      parsed = parse(text, source.base, source.origin)
    } catch (error) {
      rethrow(error)
    }
    if (source.expectId !== undefined && parsed.manifest.id !== source.expectId) {
      throw new RpcError('providers.catalog.invalid', { id: source.expectId })
    }
    return parsed
  }

  return {
    list() {
      const { loaded, skipped } = scan()
      return { plugins: loaded.map((item) => item.info), skipped }
    },

    async pick() {
      const picked = await options.pickFile?.()
      return picked === undefined ? {} : { path: picked }
    },

    install({ path: source, confirm }) {
      let parsed: { manifest: ThemePluginManifest; info: ThemePluginInfo }
      try {
        parsed = load(source)
      } catch (error) {
        if (missing(error)) throw new RpcError(ThemePluginErrorCode.NotFound)
        rethrow(error)
      }
      if (confirm !== true) {
        return {
          installed: false,
          replaces: existingOf(parsed.manifest.id).length > 0,
          plugin: parsed.info,
        }
      }
      return { installed: true, replaces: write(parsed.manifest, undefined), plugin: parsed.info }
    },

    previewText(text, source) {
      const parsed = parseText(text, source)
      return { replaces: existingOf(parsed.manifest.id).length > 0, plugin: parsed.info }
    },

    installText(text, source) {
      const parsed = parseText(text, source)
      return {
        installed: true,
        replaces: write(parsed.manifest, source.origin),
        plugin: parsed.info,
      }
    },

    remove({ id }) {
      if (!PROVIDER_PLUGIN_ID_PATTERN.test(id)) {
        throw new RpcError(ThemePluginErrorCode.NotFound, { id })
      }
      const matches = scan().all.filter((item) => item.manifest.id === id)
      if (matches.length === 0) throw new RpcError(ThemePluginErrorCode.NotFound, { id })
      for (const item of matches) fs.rmSync(item.file, { force: true })
      writeProvenance(id, undefined)
      return {}
    },
  }
}
